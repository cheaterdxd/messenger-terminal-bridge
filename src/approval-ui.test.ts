import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { getBridgePaths } from "./platform.ts";
import { startDaemon } from "./daemon.ts";
import { BridgeClient } from "./client.ts";
import { JsonLineDecoder } from "./shared.ts";

async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Approval UI test timed out"); await Bun.sleep(15); }
}

test("owner approval reviews exact payload and cannot be interleaved with a second command", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm-approval-test-"));
  const paths = getBridgePaths(process.platform, dir, dir);
  const daemon = await startDaemon({ stateDir: paths.stateDir, socketPath: paths.socketPath, port: 0 });
  const owner = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  const socket = createConnection(paths.socketPath);
  const frames: any[] = [];
  const decoder = new JsonLineDecoder();
  socket.on("data", chunk => frames.push(...decoder.push(chunk)));
  socket.on("error", () => {});
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  try {
    await waitFor(() => frames.length >= 2);
    socket.write(JSON.stringify({ type: "browser_event", event: { type: "page_snapshot", url: "https://www.facebook.com/messages/t/t1", activeThreadId: "t1", threads: [{ id: "t1", title: "Synthetic recipient", href: "https://www.facebook.com/messages/t/t1" }], messages: [] } }) + "\n");
    await waitFor(async () => (await owner.threads()).length === 1);
    const token = await owner.createToken("external", ["send"]);
    const tool = new BridgeClient({ url: daemon.url, token: token.token });
    const request = await tool.requestSend("t1", "exact approved text");
    child = Bun.spawn([process.execPath, join(import.meta.dir, "terminal.ts"), "--plain"], { env: { ...process.env, HOME: dir, LOCALAPPDATA: dir }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const terminal = child;
    let transcript = "";
    const output = (async () => { for await (const chunk of terminal.stdout as ReadableStream<Uint8Array>) transcript += Buffer.from(chunk).toString(); })();
    await waitFor(() => transcript.includes("Synthetic recipient"));
    terminal.stdin.write(`approve ${request.id}\nsend unintended\n`);
    await waitFor(() => transcript.includes("Approve this exact recipient and text?"));
    expect(transcript).toContain("exact approved text");
    expect(transcript).toContain("no additional command was executed");
    expect(frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
    terminal.stdin.write("y\n");
    await waitFor(() => frames.some(frame => frame.command?.type === "send_message"));
    const commands = frames.filter(frame => frame.command?.type === "send_message");
    expect(commands).toHaveLength(1);
    expect(commands[0].command.text).toBe("exact approved text");
    terminal.stdin.write("quit\n");
    expect(await terminal.exited).toBe(0); await output;
  } finally {
    child?.kill(); await child?.exited;
    socket.destroy(); await daemon.close(); await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
