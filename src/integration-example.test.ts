import { expect, test } from "bun:test";
import { createConnection } from "node:net";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createEventReader } from "../examples/read-events.ts";
import { JsonLineDecoder, type BridgeEvent } from "./shared.ts";

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for read-only integration example");
    await Bun.sleep(10);
  }
}

test("read-only integration accepts fragmented events and only requests refresh", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm-example-"));
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\fbterm-example-${randomUUID()}` : join(dir, "bridge.sock");
  const events: BridgeEvent[] = [];
  const errors: Error[] = [];
  const reader = await createEventReader({ stateDir: dir, socketPath, onEvent: event => events.push(event), onError: error => errors.push(error) });
  const socket = createConnection(socketPath);
  const outbound: any[] = [];
  const decoder = new JsonLineDecoder();
  socket.on("data", chunk => outbound.push(...decoder.push(chunk)));
  socket.on("error", error => errors.push(error));
  try {
    await waitFor(() => outbound.length === 2);
    expect(outbound).toEqual([{ type: "terminal_connected" }, { type: "terminal_command", command: { type: "refresh" } }]);
    const frame = Buffer.from(`${JSON.stringify({ type: "browser_event", event: { type: "notice", message: "xin chào" } })}\n`);
    socket.write(frame.subarray(0, 8));
    socket.write(frame.subarray(8));
    await waitFor(() => events.length === 1);
    expect(events[0]).toEqual({ type: "notice", message: "xin chào" });
    socket.write('{"type":"browser_event","event":{"type":"new_message","message":"invalid"}}\n');
    socket.write('{"type":"browser_event","event":{"type":"notice","message":"sentinel"}}\n');
    await waitFor(() => events.length === 2);
    expect(events[1]).toEqual({ type: "notice", message: "sentinel" });
    expect(errors).toHaveLength(0);
    if (process.platform !== "win32") expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
    socket.write("not-json\n");
    await waitFor(() => errors.length > 0);
  } finally {
    socket.destroy();
    await reader.close();
    await reader.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 10_000);
