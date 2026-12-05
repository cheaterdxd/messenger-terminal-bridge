import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, type Socket } from "node:net";
import { getBridgePaths } from "./platform.ts";
import { startDaemon } from "./daemon.ts";
import { BridgeClient } from "./client.ts";
import { JsonLineDecoder, type BridgeEvent, type ChatMessage } from "./shared.ts";

async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Notification integration test timed out"); await Bun.sleep(15); }
}

test("chat notification commands handle real daemon events, preserve Messenger unread state and suppress replay after native reconnect", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm-notify-"));
  const paths = getBridgePaths(process.platform, dir, dir);
  const daemon = await startDaemon({ stateDir: paths.stateDir, socketPath: paths.socketPath, port: 0 });
  const owner = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  const peers: Socket[] = [];
  const frames: any[] = [];
  const connect = () => {
    const peer = createConnection(paths.socketPath);
    const decoder = new JsonLineDecoder();
    peer.on("data", chunk => frames.push(...decoder.push(chunk)));
    peer.on("error", () => {});
    peers.push(peer);
    return peer;
  };
  const write = (peer: Socket, event: BridgeEvent) => peer.write(JSON.stringify({ type: "browser_event", event }) + "\n");
  const history: ChatMessage = { id: "history", threadId: "t1", sender: "Synthetic peer", text: "HISTORY_SYNTHETIC", observedAt: 1 };
  const arrival: ChatMessage = { ...history, id: "arrival", text: "LIVE_SYNTHETIC" };
  const threads = [
    { id: "t1", title: "Synthetic first", href: "https://example.invalid/t/t1", unread: false },
    { id: "t2", title: "Synthetic second", href: "https://example.invalid/t/t2", unread: true },
  ];
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  try {
    const peer = connect();
    await waitFor(() => frames.length >= 2);
    write(peer, { type: "page_snapshot", url: "https://example.invalid/t/t1", activeThreadId: "t1", threads, messages: [history] });
    await waitFor(async () => (await owner.threads()).length === 2);
    child = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "chat", "--plain", "--bell"], {
      env: { ...process.env, HOME: dir, LOCALAPPDATA: dir }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    const terminal = child;
    let transcript = "";
    let errors = "";
    const output = (async () => { for await (const chunk of terminal.stdout as ReadableStream<Uint8Array>) transcript += Buffer.from(chunk).toString(); })();
    const stderr = (async () => { for await (const chunk of terminal.stderr as ReadableStream<Uint8Array>) errors += Buffer.from(chunk).toString(); })();
    const command = async (text: string, expected: string) => {
      const start = transcript.length;
      terminal.stdin.write(text + "\n");
      await waitFor(() => transcript.slice(start).includes(expected));
      return transcript.slice(start);
    };
    await waitFor(() => transcript.includes("HISTORY_SYNTHETIC"));
    expect(await command("notifications", "Counts are observed conversations")).toContain("Alerts: 1 conversation(s). Bell on");
    await command("notifications clear", "Messenger read state is unchanged.");
    expect((await owner.threads()).find(thread => thread.id === "t2")?.unread).toBe(true);
    expect(await command("notifications", "Counts are observed conversations")).toContain("Alerts: 0 conversation(s).");

    write(peer, { type: "page_snapshot", url: "https://example.invalid/t/t1", activeThreadId: "t1", threads, messages: [history, arrival] });
    write(peer, { type: "new_message", message: arrival });
    write(peer, { type: "new_message", message: arrival });
    write(peer, { type: "new_message", message: { ...arrival, id: "self", threadId: "t2", sender: "You", text: "SELF_SYNTHETIC" } });
    await waitFor(() => transcript.includes("SELF_SYNTHETIC"));
    const pending = await command("notifications", "Counts are observed conversations");
    expect(pending).toContain("Alerts: 1 conversation(s).");
    expect(pending).toContain("[update] t1    Synthetic first");
    expect(pending).not.toContain("[update] t2");
    await command("notifications clear", "Messenger read state is unchanged.");

    peer.destroy();
    await waitFor(async () => (await owner.status()).connections === 0);
    const replacement = connect();
    await waitFor(() => frames.length >= 4);
    write(replacement, { type: "page_snapshot", url: "https://example.invalid/t/t2", activeThreadId: "t2", threads, messages: [] });
    write(replacement, { type: "new_message", message: arrival });
    // A later ordered event is a processing barrier for the replay above.
    write(replacement, { type: "notice", message: "SYNTHETIC_REPLAY_COMPLETE" });
    await waitFor(() => transcript.includes("SYNTHETIC_REPLAY_COMPLETE"));
    expect(await command("notifications", "Counts are observed conversations")).toContain("Alerts: 0 conversation(s).");
    await command("bell off", "Bell off for this chat session.");
    await command("bell on", "Sound is suppressed in plain/non-TTY output.");
    expect(transcript).not.toContain("\x07");
    expect(transcript).not.toContain("\x1b");
    expect(frames.filter(frame => frame.command?.type === "send_message")).toHaveLength(0);
    terminal.stdin.write("quit\n");
    expect(await terminal.exited).toBe(0);
    await Promise.all([output, stderr]);
    expect(errors).toBe("");
  } finally {
    child?.kill(); await child?.exited;
    for (const peer of peers) peer.destroy();
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
