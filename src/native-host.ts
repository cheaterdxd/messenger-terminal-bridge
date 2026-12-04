import { createConnection } from "node:net";
import { readFile } from "node:fs/promises";
import { getBridgePaths } from "./platform.ts";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { JsonLineDecoder, NativeFrameDecoder, encodeNativeFrame, isBridgeEvent, isBrowserCommand, isRecord } from "./shared.ts";

const { configPath, socketPath } = getBridgePaths();
const parsedConfig: unknown = JSON.parse(await readFile(configPath, "utf8"));
if (!parsedConfig || typeof parsedConfig !== "object" || !("extensionId" in parsedConfig) || typeof parsedConfig.extensionId !== "string") {
  throw new Error("Invalid fbterm configuration; rerun `bun run install-host -- <extension-id>`.");
}
const expectedOrigin = `chrome-extension://${parsedConfig.extensionId}/`;
if (process.argv[2] !== expectedOrigin) {
  console.error("Rejected native messaging caller: extension origin did not match the installed extension.");
  process.exit(1);
}

let stdoutBroken = false;
function sendNative(value: unknown) {
  if (stdoutBroken) return;
  try {
    const frame = encodeNativeFrame(value);
    process.stdout.write(frame);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
}

const input = process.stdin;
const socket = createConnection(socketPath);
socket.on("connect", () => socket.write(JSON.stringify({ type: "native_hello", identity: RUNTIME_BUILD,
  runtime: (globalThis as any).__FBTERM_COMPILED__ ? "binary" : "source" }) + "\n"));
// A stopped/restarted daemon must release Chrome's native port, otherwise the
// worker retains a live-looking host with a dead socket and cannot reconnect.
socket.on("close", () => input.destroy());
socket.on("error", error => {
  console.error(`Cannot connect to fbterm daemon: ${error.message}`);
  process.exitCode = 1;
  input.destroy();
});
const socketDecoder = new JsonLineDecoder();
socket.on("data", chunk => {
  try {
    for (const value of socketDecoder.push(chunk)) {
      if (isRecord(value) && value.type === "terminal_connected") continue;
      if (isRecord(value) && value.type === "terminal_command" && isBrowserCommand(value.command)) sendNative({ type: "browser_command", command: value.command });
    }
  } catch (error) {
    console.error("Invalid daemon bridge frame; payload omitted.");
    process.exitCode = 1;
    socket.destroy();
  }
});

const frameDecoder = new NativeFrameDecoder();
input.on("data", chunk => {
  try {
    for (const value of frameDecoder.push(Buffer.from(chunk))) {
      if (isBridgeEvent(value)) socket.write(`${JSON.stringify({ type: "browser_event", event: value })}\n`);
    }
  } catch (error) {
    console.error("Invalid Chrome message; payload omitted.");
    process.exitCode = 1;
    socket.destroy();
    input.destroy();
  }
});
input.on("end", () => socket.end());
input.on("error", error => {
  console.error(`Native messaging stdin failed: ${error.message}`);
  process.exitCode = 1;
  socket.destroy();
});
process.stdout.on("error", () => { stdoutBroken = true; process.exitCode = 1; socket.destroy(); input.destroy(); });
process.on("SIGTERM", () => { socket.end(); input.destroy(); });
