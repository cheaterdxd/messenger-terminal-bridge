import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { request as httpRequest } from "node:http";
import { startDaemon } from "./daemon.ts";
import { BridgeClient } from "./client.ts";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { JsonLineDecoder, type BridgeEvent } from "./shared.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 3000;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Daemon test timed out"); await Bun.sleep(10); }
}
async function setup(options: { now?: () => number } = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), "fbterm-daemon-test-"));
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\fbterm-daemon-test-${randomUUID()}` : join(stateDir, "bridge.sock");
  cleanup.push(() => rm(stateDir, { recursive: true, force: true }));
  const daemon = await startDaemon({ port: 0, stateDir, socketPath, ...options });
  cleanup.push(daemon.close);
  const owner = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  async function browser(threadId = "t1", tabId?: number) {
    const socket = createConnection(socketPath);
    const frames: any[] = [];
    const decoder = new JsonLineDecoder();
    socket.on("data", chunk => frames.push(...decoder.push(chunk)));
    socket.on("error", () => {});
    cleanup.push(async () => { socket.destroy(); });
    await waitFor(() => frames.length >= 2);
    const emit = (event: BridgeEvent, metadata: Record<string, unknown> = {}) => socket.write(JSON.stringify({ type: "browser_event", event: { ...event, ...(tabId === undefined ? {} : { tabId }), ...metadata } }) + "\n");
    emit({ type: "page_snapshot", url: `https://www.facebook.com/messages/t/${threadId}`, activeThreadId: threadId, threads: [{ id: threadId, title: "Synthetic conversation", href: `https://www.facebook.com/messages/t/${threadId}` }], messages: [] });
    await waitFor(async () => (await owner.threads()).some(thread => thread.id === threadId));
    return { socket, frames, emit };
  }
  return { daemon, owner, stateDir, browser };
}

test("an idle SSE subscription survives beyond Bun's default HTTP idle timeout", async () => {
  const { owner } = await setup();
  const events = owner.events();
  expect((await events.next()).value?.kind).toBe("state");
  let result: IteratorResult<any> | undefined;
  let failure: unknown;
  const pending = events.next().then(value => { result = value; }, error => { failure = error; });
  try {
    // Cross both common HTTP idle thresholds and the first 15s heartbeat.
    // Keep this real-time test: short mocked streams missed this regression.
    await Bun.sleep(17_000);
    expect(failure).toBeUndefined();
    expect(result).toBeUndefined();
    const request = await owner.requestSend("t1", "synthetic idle-stream check");
    await pending;
    expect(result?.done).toBe(false);
    expect(result?.value.kind).toBe("approval");
    expect(result?.value.send.id).toBe(request.id);
  } finally { await events.return(undefined).catch(() => {}); }
}, 25_000);

test("API rejects missing credentials, browser origins, hostile Host and redirects", async () => {
  const { daemon } = await setup();
  expect((await fetch(daemon.url + "/v1/threads")).status).toBe(401);
  expect((await fetch(daemon.url + "/v1/health")).status).toBe(401);
  expect((await fetch(daemon.url + "/v1/threads", { headers: { Authorization: `Bearer ${daemon.ownerToken}`, Origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(daemon.url + "/v1/threads", { headers: { Authorization: `Bearer ${daemon.ownerToken}`, Host: "evil.example" } })).status).toBe(403);
  expect(() => new BridgeClient({ url: "http://evil.example", token: daemon.ownerToken })).toThrow();
});

test("scoped tokens enforce capabilities and revocation, and never serialize owner secrets", async () => {
  const { owner, daemon } = await setup();
  const issued = await owner.createToken("Read tool", ["read"]);
  const reader = new BridgeClient({ url: daemon.url, token: issued.token });
  expect(await reader.threads()).toEqual([]);
  expect((await reader.health()).schema).toBe(1);
  await expect(reader.draft("t1", "hello")).rejects.toMatchObject({ status: 403 });
  await expect(reader.requestSend("t1", "hello")).rejects.toMatchObject({ status: 403 });
  await expect(reader.createToken("escalation", ["send"])).rejects.toMatchObject({ status: 403 });
  expect(JSON.stringify(owner)).not.toContain(daemon.ownerToken);
  await owner.revokeToken(issued.id);
  await expect(reader.threads()).rejects.toMatchObject({ status: 401 });
});

test("revocation closes live readers even when persistence fails", async () => {
  const { owner, daemon, stateDir } = await setup();
  const token = await owner.createToken("reader", ["read"]);
  const reader = new BridgeClient({ url: daemon.url, token: token.token });
  const stop = new AbortController();
  const events = reader.events({ signal: stop.signal });
  try {
    expect((await events.next()).value?.kind).toBe("state");
    await rm(join(stateDir, "clients.json"));
    await mkdir(join(stateDir, "clients.json")); // deterministic write failure
    await expect(owner.revokeToken(token.id)).rejects.toMatchObject({ status: 500 });
    await expect(reader.health()).rejects.toMatchObject({ status: 401 });
    expect((await events.next()).done).toBe(true);
  } finally { stop.abort(); await events.return(undefined); }
});

test("revocation during a partial request body prevents later draft dispatch", async () => {
  const { owner, daemon, browser } = await setup();
  const source = await browser();
  const token = await owner.createToken("partial upload", ["draft"]);
  const body = JSON.stringify({ type: "draft_message", threadId: "t1", text: "synthetic only" });
  let finish!: (status: number) => void;
  let fail!: (error: Error) => void;
  const response = new Promise<number>((resolve, reject) => { finish = resolve; fail = reject; });
  const request = httpRequest(daemon.url + "/v1/commands", { method: "POST", headers: {
    Authorization: `Bearer ${token.token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
  } }, result => { result.resume(); result.on("end", () => finish(result.statusCode!)); });
  request.on("error", fail);
  try {
    request.write(body.slice(0, 12));
    await Bun.sleep(100);
    await owner.revokeToken(token.id);
    request.end(body.slice(12));
    expect(await response).toBe(401);
    expect(source.frames.some(frame => frame.command?.type === "draft_message")).toBe(false);
  } finally { request.destroy(); }
});

test("cache upserts identity updates and multiple SDK subscribers do not own the browser bridge", async () => {
  const { owner, browser } = await setup();
  const a = owner.events(); const b = owner.events();
  expect((await a.next()).value?.kind).toBe("state");
  expect((await b.next()).value?.kind).toBe("state");
  const source = await browser();
  const message = { id: "m1", threadId: "t1", sender: "Other", text: "hello", observedAt: 1 };
  source.emit({ type: "new_message", message });
  source.emit({ type: "page_snapshot", url: "https://www.facebook.com/messages/t/t1", activeThreadId: "t1", threads: [], messages: [{ ...message, sender: "You" }] });
  await waitFor(async () => (await owner.messages("t1"))[0]?.sender === "You");
  expect(await owner.messages("t1")).toHaveLength(1);
  await a.return(undefined); await b.return(undefined);
  expect((await owner.status()).connected).toBe(true);
  source.emit({ type: "new_message", message: { ...message, id: "m2" } });
  await waitFor(async () => (await owner.messages("t1")).length === 2);
});

test("health reports exact observed layers without leaking extra fields, and only protocol mismatch blocks writes", async () => {
  const { owner, browser } = await setup();
  const source = await browser("t1", 7);
  expect((await owner.health()).native[0].identity).toBeUndefined();
  source.socket.write(JSON.stringify({ type: "native_hello", identity: { ...RUNTIME_BUILD, privateExtra: "PRIVATE_SENTINEL" }, runtime: "source" }) + "\n");
  source.emit({ type: "bridge_health", worker: RUNTIME_BUILD, content: { ...RUNTIME_BUILD, buildId: "ffffffffffffffff", privateExtra: "PRIVATE_SENTINEL" } as any,
    page: { threadId: "t1", editorAvailable: true, editorWritable: true, visibility: "hidden", privateExtra: "PRIVATE_SENTINEL" } as any });
  await waitFor(async () => (await owner.health()).pages.some(page => page.content?.buildId === "ffffffffffffffff"));
  const health = await owner.health();
  expect(health.native[0].identity).toEqual(RUNTIME_BUILD);
  expect(JSON.stringify(health)).not.toContain("PRIVATE_SENTINEL");
  expect(JSON.stringify(health)).not.toContain("Synthetic conversation");
  // Different code builds can remain wire-compatible; do not add a new focus/readiness gate.
  await owner.command({ type: "open_thread", threadId: "t1" });
  source.emit({ type: "bridge_health", worker: { ...RUNTIME_BUILD, protocol: 2 }, content: RUNTIME_BUILD });
  await waitFor(async () => (await owner.health()).pages[0]?.worker?.protocol === 2);
  await expect(owner.command({ type: "draft_message", threadId: "t1", text: "hello" })).rejects.toMatchObject({ status: 409 });
  expect(source.frames.filter(frame => frame.command?.type === "draft_message")).toHaveLength(0);
});

test("external sends require single-use owner approval and route to only one socket", async () => {
  const { owner, daemon, browser } = await setup();
  const source = await browser();
  const unrelated = await browser("t2");
  const issued = await owner.createToken("Send requester", ["send"]);
  const requester = new BridgeClient({ url: daemon.url, token: issued.token });
  await expect(requester.health()).rejects.toMatchObject({ status: 403 });
  const pending = await requester.requestSend("t1", "hello");
  expect(pending.status).toBe("pending");
  expect(source.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
  await expect(requester.approveSend(pending.id)).rejects.toMatchObject({ status: 403 });
  await expect(owner.request("/v1/commands", { method: "POST", body: { type: "send_message", threadId: "t1", text: "bypass", requestId: "r" } })).rejects.toMatchObject({ status: 400 });
  expect((await owner.approveSend(pending.id)).status).toBe("dispatched");
  await expect(owner.approveSend(pending.id)).rejects.toMatchObject({ status: 409 });
  await waitFor(() => source.frames.some(frame => frame.command?.type === "send_message"));
  expect(source.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(1);
  expect(unrelated.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
  unrelated.emit({ type: "send_result", threadId: "t1", requestId: pending.id, status: "confirmed" });
  await Bun.sleep(20);
  expect((await requester.sendResult(pending.id)).status).toBe("dispatched");
  source.emit({ type: "send_result", threadId: "t1", requestId: pending.id, status: "confirmed" });
  await waitFor(async () => (await requester.sendResult(pending.id)).status === "confirmed");
});

test("one tab cannot dispatch two send approvals concurrently", async () => {
  const { owner, browser } = await setup();
  const source = await browser();
  const first = await owner.requestSend("t1", "same text");
  const second = await owner.requestSend("t1", "same text");
  await owner.approveSend(first.id);
  await expect(owner.approveSend(second.id)).rejects.toMatchObject({ status: 409 });
  expect((await owner.sendResult(second.id)).status).toBe("pending");
  source.emit({ type: "send_result", threadId: "t1", requestId: first.id, status: "confirmed" });
  await waitFor(async () => (await owner.sendResult(first.id)).status === "confirmed");
  await owner.approveSend(second.id);
  await waitFor(() => source.frames.filter(frame => frame.command?.type === "send_message").length === 2);
});

test("ambiguous routes fail without broadcasting or consuming the approval", async () => {
  const { owner, browser } = await setup();
  const first = await browser(); const second = await browser();
  await Bun.sleep(30);
  const request = await owner.requestSend("t1", "hello");
  await expect(owner.approveSend(request.id)).rejects.toMatchObject({ status: 409 });
  expect((await owner.sendResult(request.id)).status).toBe("pending");
  expect(first.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
  expect(second.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
});

test("tab routing is daemon-owned, strips injected tabId, and removes closed-tab ambiguity", async () => {
  const { owner, browser } = await setup();
  const source = await browser("t1", 7);
  await owner.request("/v1/commands", { method: "POST", body: { type: "draft_message", threadId: "t1", text: "hello", tabId: 999 } });
  await waitFor(() => source.frames.some(frame => frame.command?.type === "draft_message"));
  expect(source.frames.find(frame => frame.command?.type === "draft_message").command).toEqual({ type: "draft_message", threadId: "t1", text: "hello", tabId: 7 });
  source.emit({ type: "page_snapshot", url: "https://www.facebook.com/messages/t/t1", activeThreadId: "t1", threads: [], messages: [] }, { tabId: 11 });
  await Bun.sleep(20);
  await expect(owner.command({ type: "open_thread", threadId: "t1" })).rejects.toMatchObject({ status: 409 });
  source.emit({ type: "notice", message: "A Messenger tab closed." }, { closedTabId: 11 });
  await Bun.sleep(20);
  await owner.command({ type: "open_thread", threadId: "t1" });
  await waitFor(() => source.frames.some(frame => frame.command?.type === "open_thread"));
  expect(source.frames.find(frame => frame.command?.type === "open_thread").command.tabId).toBe(7);
});

test("expired approvals cannot dispatch and dispatched requests time out without retry", async () => {
  let clock = 1000;
  const { owner, browser } = await setup({ now: () => clock });
  const source = await browser();
  const expired = await owner.requestSend("t1", "old");
  clock += 120_001;
  await expect(owner.approveSend(expired.id)).rejects.toMatchObject({ status: 409 });
  expect((await owner.sendResult(expired.id)).status).toBe("expired");
  const dispatched = await owner.requestSend("t1", "new");
  await owner.approveSend(dispatched.id);
  clock += 20_001;
  await waitFor(async () => (await owner.sendResult(dispatched.id)).status === "unknown");
  expect(source.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(1);
});

test("revocation closes the existing event subscription", async () => {
  const { owner, daemon } = await setup();
  const credential = await owner.createToken("Read subscriber", ["read"]);
  const reader = new BridgeClient({ url: daemon.url, token: credential.token });
  const events = reader.events();
  await events.next();
  await owner.revokeToken(credential.id);
  expect((await events.next()).done).toBe(true);
});

test("scoped tokens survive restart but send requests are deliberately not replayed", async () => {
  const { owner, daemon, stateDir } = await setup();
  const credential = await owner.createToken("Persistent requester", ["read", "send"]);
  const requester = new BridgeClient({ url: daemon.url, token: credential.token });
  const pending = await requester.requestSend("t1", "hello");
  await daemon.close();
  const restarted = await startDaemon({ stateDir, socketPath: daemon.socketPath, port: 0 });
  cleanup.push(restarted.close);
  const sameTool = new BridgeClient({ url: restarted.url, token: credential.token });
  expect(await sameTool.threads()).toEqual([]);
  await expect(sameTool.sendResult(pending.id)).rejects.toMatchObject({ status: 404 });
});

test("browser disconnect after dispatch becomes unknown and is not replayed", async () => {
  const { owner, browser } = await setup();
  const source = await browser();
  const pending = await owner.requestSend("t1", "hello");
  await owner.approveSend(pending.id);
  source.socket.destroy();
  await waitFor(async () => (await owner.sendResult(pending.id)).status === "unknown");
  const next = await browser();
  expect(next.frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
});
