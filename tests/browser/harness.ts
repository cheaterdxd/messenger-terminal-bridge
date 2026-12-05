import { createServer } from "node:http";
import { createConnection, type Socket } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import type { Page } from "@playwright/test";
import { BridgeClient } from "../../src/client.ts";
import { getBridgePaths } from "../../src/platform.ts";
import { JsonLineDecoder, isBridgeEvent } from "../../src/shared.ts";
import type { RuntimeIdentity } from "../../src/runtime-health.ts";

export async function eventually(check: () => boolean | Promise<boolean>, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Synthetic lifecycle condition timed out (no payload logged)"); await new Promise(resolve => setTimeout(resolve, 25)); }
}
export async function fixtureHarness(page: Page) {
  const root = process.cwd();
  const identity: RuntimeIdentity = JSON.parse(await readFile(resolve("generated/runtime-build.json"), "utf8"));
  const directory = await mkdtemp(join(tmpdir(), "fbterm-browser-fixture-"));
  const paths = getBridgePaths(process.platform, directory, directory);
  const env = { ...process.env, HOME: directory, LOCALAPPDATA: directory };
  const bun = process.env.FBTERM_BUN_PATH;
  if (!bun) throw new Error("Use bun run test:browser so the fixture can locate Bun explicitly");
  const body = await readFile(resolve("tests/browser/messenger-fixture.html"));
  const source = await readFile(resolve("extension/content.js"), "utf8");
  const site = createServer((request, response) => {
    if (request.url?.startsWith("/messages/t/t1")) { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end(body); }
    else { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(site.address() as any).port}`;
  await page.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  let daemon: ChildProcess | undefined;
  let socket: Socket | undefined;
  // Worker timeout/crash must not strand a synthetic daemon on the machine.
  const killFixture = () => { socket?.destroy(); daemon?.kill(); site.close(); };
  process.once("exit", killFixture);
  let bridge: BridgeClient;
  const commands: any[] = [];
  const streams: { stop: AbortController; task: Promise<void>; expectedClose: boolean }[] = [];
  const records = new Map<string, any>();
  const metrics = { unexpectedStreamEnds: 0, newLogicalMessages: 0, subscriptions: 0, browserCommands: 0, sendsRequested: 0 };
  async function startDaemon() {
    daemon = spawn(bun!, [resolve(root, "src/cli.ts"), "daemon", "run", "--port", "0"], { cwd: root, env, stdio: ["ignore", "ignore", "ignore"] });
    daemon.on("error", () => {});
    await eventually(async () => { try { bridge = await BridgeClient.localOwner(paths.stateDir); await bridge.status(); return true; } catch { return false; } });
  }
  async function connectNative() {
    socket = createConnection(paths.socketPath);
    socket.on("error", () => {});
    const decoder = new JsonLineDecoder();
    socket.on("connect", () => socket!.write(JSON.stringify({ type: "native_hello", identity, runtime: "source" }) + "\n"));
    socket.on("data", chunk => {
      for (const value of decoder.push(chunk) as any[]) {
        if (value.type !== "terminal_command") continue;
        commands.push(value.command); metrics.browserCommands++;
        void page.evaluate(command => { (window as any).__fixtureCommand?.(command); }, value.command).catch(() => {});
      }
    });
    await eventually(async () => (await bridge.status()).connected);
  }
  await page.exposeFunction("__fixtureEmit", (message: any) => {
    if (!socket || socket.destroyed) return;
    if (message.bridgeBuild && message.pageHealth) socket.write(JSON.stringify({ type: "browser_event", event: { type: "bridge_health", worker: identity, content: message.bridgeBuild, page: message.pageHealth, tabId: 7 } }) + "\n");
    if (isBridgeEvent(message)) socket.write(JSON.stringify({ type: "browser_event", event: { ...message, tabId: 7 } }) + "\n");
  });
  await page.addInitScript(() => {
    const browser = window as any;
    browser.chrome = { ...(browser.chrome || {}), runtime: { id: "synthetic-local-fixture", onMessage: { addListener(fn: any) { browser.__fixtureCommand = fn; } },
      sendMessage(value: any, callback: () => void) { void browser.__fixtureEmit(value).then(() => callback?.()).catch(() => callback?.()); } } };
  });
  async function load(build: RuntimeIdentity = identity) {
    await page.goto(origin + "/messages/t/t1");
    await page.evaluate(value => { (window as any).__FBTERM_BUILD__ = value; }, build);
    await page.addScriptTag({ content: source });
    await eventually(async () => (await bridge.health()).pages.some(entry => entry.content?.buildId === build.buildId));
  }
  function subscribe() {
    const item = { stop: new AbortController(), task: Promise.resolve(), expectedClose: false };
    item.task = (async () => {
      try {
        for await (const event of bridge.events({ signal: item.stop.signal })) {
          const messages = event.kind === "state" ? event.state.messages
            : event.kind === "browser_event" && event.event.type === "page_snapshot" ? event.event.messages
            : event.kind === "browser_event" && event.event.type === "new_message" ? [event.event.message] : [];
          for (const message of messages) {
            const key = JSON.stringify([message.threadId, message.id]);
            if (!records.has(key)) metrics.newLogicalMessages++;
            records.set(key, message);
            if (records.size > 3000) records.delete(records.keys().next().value!);
          }
        }
        if (!item.expectedClose && !item.stop.signal.aborted) metrics.unexpectedStreamEnds++;
      } catch { if (!item.expectedClose && !item.stop.signal.aborted) metrics.unexpectedStreamEnds++; }
    })();
    metrics.subscriptions++; streams.push(item);
    return async () => { item.expectedClose = true; item.stop.abort(); await item.task; };
  }
  async function send(text: string) {
    const request = await bridge.requestSend("t1", text); metrics.sendsRequested++;
    await bridge.approveSend(request.id);
    await eventually(async () => !["pending", "dispatched"].includes((await bridge.sendResult(request.id)).status));
    return bridge.sendResult(request.id);
  }
  async function restartDaemon() {
    for (const stream of streams) { stream.expectedClose = true; stream.stop.abort(); }
    await Promise.all(streams.map(stream => stream.task));
    socket?.destroy();
    const stopped = daemon!;
    const exit = new Promise<void>(resolve => stopped.once("exit", () => resolve()));
    await bridge.request("/v1/shutdown", { method: "POST" });
    await exit;
    await startDaemon(); await connectNative();
    await eventually(async () => (await bridge.threads()).length === 1);
  }
  try { await startDaemon(); await connectNative(); }
  catch (error) { socket?.destroy(); daemon?.kill(); site.close(); await rm(directory, { recursive: true, force: true }); throw error; }
  return { identity, origin, metrics, records, commands, load, subscribe, send, restartDaemon,
    client: () => bridge,
    async reconnectNative() {
      const old = socket!; const closed = new Promise<void>(resolve => old.once("close", () => resolve()));
      old.destroy(); await closed;
      await eventually(async () => !(await bridge.status()).connected);
      await connectNative(); await eventually(async () => (await bridge.health()).pages.some(entry => !!entry.content));
    },
    async close() {
      for (const stream of streams) { stream.expectedClose = true; stream.stop.abort(); }
      await Promise.all(streams.map(stream => stream.task));
      socket?.destroy();
      const child = daemon;
      if (child && child.exitCode === null) {
        const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
        await bridge.request("/v1/shutdown", { method: "POST" }).catch(() => { child.kill(); });
        await exited;
      }
      await new Promise<void>(resolve => site.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
      process.removeListener("exit", killFixture);
    },
  };
}
