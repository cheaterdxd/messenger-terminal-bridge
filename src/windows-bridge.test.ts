import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBridgePaths } from "./platform.ts";
import { encodeNativeFrame, NativeFrameDecoder } from "./shared.ts";
import { startDaemon } from "./daemon.ts";
import { BridgeClient } from "./client.ts";

async function waitFor(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4_000;
  while (!await predicate()) { if (Date.now() > deadline) throw new Error("Timed out waiting for daemon/native/terminal integration"); await Bun.sleep(20); }
}
async function collect(stream: ReadableStream<Uint8Array>, onChunk: (chunk: Uint8Array) => void) { for await (const chunk of stream) onChunk(chunk); }

test("malformed Chrome JSON closes the native connection without logging its private payload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm-invalid-native-"));
  const env = { ...process.env, LOCALAPPDATA: dir, HOME: dir };
  const paths = getBridgePaths(process.platform, dir, dir);
  await mkdir(paths.stateDir, { recursive: true });
  const extensionId = "a".repeat(32);
  await writeFile(paths.configPath, JSON.stringify({ extensionId }));
  const daemon = await startDaemon({ stateDir: paths.stateDir, socketPath: paths.socketPath, port: 0 });
  const client = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  const host = Bun.spawn([process.execPath, join(import.meta.dir, "native-host.ts"), `chrome-extension://${extensionId}/`], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  try {
    await waitFor(async () => (await client.status()).connected);
    const payload = Buffer.from('{"PRIVATE_SYNTHETIC_SENTINEL": invalid}');
    const header = Buffer.alloc(4); header.writeUInt32LE(payload.length);
    host.stdin.write(Buffer.concat([header, payload]));
    await waitFor(() => host.exitCode !== null);
    expect(await host.exited).toBe(1);
    const diagnostic = await new Response(host.stderr).text();
    expect(diagnostic).toContain("payload omitted");
    expect(diagnostic).not.toContain("PRIVATE_SYNTHETIC_SENTINEL");
    await waitFor(async () => !(await client.status()).connected);
  } finally {
    host.kill(); await host.exited; await daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("native host, daemon API and terminal exchange data; closing the terminal leaves observation alive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm bridge "));
  const env = { ...process.env, LOCALAPPDATA: dir, HOME: dir };
  const paths = getBridgePaths(process.platform, dir, dir);
  await mkdir(paths.stateDir, { recursive: true });
  const extensionId = "a".repeat(32);
  await writeFile(paths.configPath, JSON.stringify({ extensionId }));
  const daemon = await startDaemon({ stateDir: paths.stateDir, socketPath: paths.socketPath, port: 0 });
  const owner = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  const terminal = Bun.spawn([process.execPath, join(import.meta.dir, "terminal.ts")], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let native: ReturnType<typeof Bun.spawn> | undefined;
  let terminalOutput = "";
  const outputTask = collect(terminal.stdout, chunk => { terminalOutput += Buffer.from(chunk).toString(); });
  try {
    await waitFor(() => terminalOutput.includes("Messenger:"));
    const host = Bun.spawn([process.execPath, join(import.meta.dir, "native-host.ts"), `chrome-extension://${extensionId}/`], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    native = host;
    const frames: unknown[] = [];
    const decoder = new NativeFrameDecoder();
    const nativeOutputTask = collect(host.stdout, chunk => { frames.push(...decoder.push(Buffer.from(chunk))); });
    await waitFor(async () => (await owner.status()).connected);
    host.stdin.write(encodeNativeFrame({ type: "notice", message: "bridge hoạt động" }));
    await waitFor(() => terminalOutput.includes("bridge hoạt động"));
    terminal.stdin.write("refresh\n");
    await waitFor(() => frames.length > 0);
    expect(frames[0]).toEqual({ type: "browser_command", command: { type: "refresh" } });
    const snapshot = { type: "page_snapshot", url: "https://www.facebook.com/messages/t/t1", activeThreadId: "t1",
      threads: [{ id: "t1", title: "Alice", href: "https://www.facebook.com/messages/t/t1" }],
      messages: [{ id: "m1", threadId: "t1", sender: "Other", text: "hello", observedAt: 1 }] };
    host.stdin.write(encodeNativeFrame(snapshot)); host.stdin.write(encodeNativeFrame(snapshot));
    // Sidebar virtualization changes the visible count, not the conversation.
    host.stdin.write(encodeNativeFrame({ ...snapshot, threads: [...snapshot.threads, { id: "t2", title: "Synthetic second thread", href: "https://www.facebook.com/messages/t/t2" }] }));
    host.stdin.write(encodeNativeFrame(snapshot));
    host.stdin.write(encodeNativeFrame({ type: "notice", message: "snapshot check finished" }));
    await waitFor(() => terminalOutput.includes("snapshot check finished"));
    expect(terminalOutput.split("[Alice] Other: hello").length - 1).toBe(1);
    expect(terminalOutput.split("Messenger: Alice.").length - 1).toBe(1);
    terminal.stdin.write("quit\n");
    expect(await terminal.exited).toBe(0); await outputTask;
    expect((await owner.status()).connected).toBe(true);
    // Browser continues producing data without a terminal client.
    host.stdin.write(encodeNativeFrame({ type: "new_message", message: { id: "m2", threadId: "t1", sender: "Alice", text: "while UI closed", observedAt: 2 } }));
    await waitFor(async () => (await owner.messages("t1")).length === 2);
    // Daemon shutdown must release Chrome's host even with stdin still open.
    await daemon.close();
    expect(await host.exited).toBe(0); await nativeOutputTask;
  } finally {
    native?.kill(); terminal.kill();
    await Promise.all([terminal.exited, native?.exited]);
    await daemon.close(); await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
