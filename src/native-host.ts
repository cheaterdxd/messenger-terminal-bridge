import { createConnection } from "node:net";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { JsonLineDecoder, NativeFrameDecoder, encodeNativeFrame, isBridgeEvent, isBrowserCommand, isRecord } from "./shared.ts";

const stateDir = join(homedir(), ".local", "share", "fbterm");
const configPath = join(stateDir, "config.json");
const socketPath = join(stateDir, "bridge.sock");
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
socket.on("error", error => {
  console.error(`Cannot connect to fbterm terminal app: ${error.message}`);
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
    console.error(`Invalid terminal bridge frame: ${error instanceof Error ? error.message : error}`);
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
    console.error(`Invalid Chrome message: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
    input.destroy();
  }
});
input.on("end", () => socket.end());
input.on("error", error => {
  console.error(`Native messaging stdin failed: ${error.message}`);
  process.exitCode = 1;
});
process.stdout.on("error", () => { stdoutBroken = true; process.exitCode = 1; });
process.on("SIGTERM", () => { socket.end(); input.destroy(); });
