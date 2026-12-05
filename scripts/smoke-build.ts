import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getBridgePaths } from "../src/platform.ts";
import { BridgeClient } from "../src/client.ts";
import { encodeNativeFrame } from "../src/shared.ts";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const os = process.platform === "win32" ? "windows" : "linux";
const suffix = process.platform === "win32" ? ".exe" : "";
const directory = resolve("dist", `fbterm-${os}-x64`);
const executable = join(directory, "fbterm" + suffix);
const nativeExecutable = join(directory, "fbterm-native-host" + suffix);
const expectedBuild = JSON.parse(await readFile(join(directory, "BUILD.json"), "utf8"));
const version = Bun.spawnSync([executable, "--version"]);
if (version.exitCode !== 0 || version.stdout.toString().trim() !== "0.2.0") throw new Error("Compiled CLI version smoke failed");
const dir = await mkdtemp(join(tmpdir(), "fbterm-binary-smoke-"));
const env = { ...process.env, HOME: dir, LOCALAPPDATA: dir };
const paths = getBridgePaths(process.platform, dir, dir);
await mkdir(paths.stateDir, { recursive: true });
const extensionId = "a".repeat(32);
await writeFile(paths.configPath, JSON.stringify({ extensionId }));
const daemon = Bun.spawn([executable, "daemon", "run", "--port", "0"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
let native: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
let terminal: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
let detachedOwner: BridgeClient | undefined;
async function waitFor(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10_000;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Binary smoke timed out"); await Bun.sleep(30); }
}
try {
  let owner: BridgeClient | undefined;
  await waitFor(async () => { try { owner = await BridgeClient.localOwner(paths.stateDir); await owner.status(); return true; } catch { return false; } });
  native = Bun.spawn([nativeExecutable, `chrome-extension://${extensionId}/`], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  await waitFor(async () => (await owner!.health()).native.some(peer => peer.identity?.buildId === expectedBuild.buildId && peer.runtime === "binary"));
  const history = { id: "history", threadId: "smoke", sender: "Synthetic peer", text: "SYNTHETIC_HISTORY_SMOKE", observedAt: 1 };
  const snapshot = { type: "page_snapshot" as const, url: "https://www.facebook.com/messages/t/smoke", activeThreadId: "smoke", threads: [{ id: "smoke", title: "Synthetic smoke", href: "https://www.facebook.com/messages/t/smoke", unread: false }], messages: [history] };
  native.stdin.write(encodeNativeFrame(snapshot));
  await waitFor(async () => (await owner!.threads()).length === 1);
  terminal = Bun.spawn([executable, "chat", "--plain", "--bell"], { env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let transcript = "";
  const output = (async () => { for await (const chunk of terminal!.stdout as ReadableStream<Uint8Array>) transcript += Buffer.from(chunk).toString(); })();
  await waitFor(() => transcript.includes("SYNTHETIC_HISTORY_SMOKE"));
  const chatCommand = async (text: string, expected: string) => {
    const start = transcript.length;
    terminal!.stdin.write(text + "\n");
    await waitFor(() => transcript.slice(start).includes(expected));
  };
  await chatCommand("notifications", "Alerts: 0 conversation(s). Bell on");
  const arrival = { ...history, id: "arrival", text: "SYNTHETIC_ARRIVAL_SMOKE" };
  native.stdin.write(encodeNativeFrame({ ...snapshot, messages: [history, arrival] }));
  native.stdin.write(encodeNativeFrame({ type: "new_message", message: arrival }));
  await waitFor(() => transcript.includes("SYNTHETIC_ARRIVAL_SMOKE"));
  await chatCommand("notifications", "Alerts: 1 conversation(s). Bell on");
  await chatCommand("notifications clear", "Messenger read state is unchanged.");
  native.stdin.write(encodeNativeFrame({ type: "new_message", message: arrival }));
  native.stdin.write(encodeNativeFrame({ type: "notice", message: "SYNTHETIC_REPLAY_SMOKE" }));
  await waitFor(() => transcript.includes("SYNTHETIC_REPLAY_SMOKE"));
  await chatCommand("notifications", "Alerts: 0 conversation(s). Bell on");
  await chatCommand("bell off", "Bell off for this chat session.");
  if (transcript.includes("\x07") || transcript.includes("\x1b")) throw new Error("Compiled plain chat emitted terminal controls");
  terminal.stdin.write("quit\n");
  if (await terminal.exited !== 0) throw new Error("Compiled terminal failed");
  await output;
  if (!(await owner!.status()).connected) throw new Error("Closing compiled chat stopped observation");
  // Keep Chrome-side stdin open: stopping the daemon must still terminate
  // the native host so the extension can reconnect after a daemon restart.
  // The bundled SDK must load in ordinary Node, not only in Bun.
  const node = Bun.spawnSync(["node", "--input-type=module", "-e", `const {BridgeClient}=await import(${JSON.stringify(pathToFileURL(resolve("dist/sdk/client.js")).href)}); const c=new BridgeClient({url:${JSON.stringify(owner!.url)},token:process.env.SMOKE_TOKEN}); if((await c.threads()).length!==1 || (await c.health()).daemon.buildId!==${JSON.stringify(expectedBuild.buildId)}) process.exit(1); const controls=[new AbortController(),new AbortController()]; const streams=controls.map(control=>c.events({signal:control.signal})); await Promise.all(streams.map(stream=>stream.next())); const pending=Promise.all(streams.map(stream=>stream.next())); const deadline=setTimeout(()=>process.exit(1),3000); deadline.unref(); controls.forEach(control=>control.abort()); await pending; clearTimeout(deadline);`], { env: { ...process.env, SMOKE_TOKEN: (JSON.parse(await readFile(join(paths.stateDir, "daemon.json"), "utf8"))).token } });
  if (node.exitCode !== 0) throw new Error("Built Node SDK smoke failed");
  const mcpToken = await owner!.createToken("Compiled MCP smoke", ["read"]);
  const transport = new StdioClientTransport({ command: executable, args: ["mcp"], env: { ...Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), FBTERM_URL: owner!.url, FBTERM_TOKEN: mcpToken.token, FBTERM_TOKEN_FILE: "", FBTERM_MCP_WRITE: "0" }, stderr: "pipe" });
  const mcp = new McpClient({ name: "binary-smoke", version: "1.0.0" });
  try {
    await mcp.connect(transport);
    if (!(await mcp.listTools()).tools.some(tool => tool.name === "messenger_get_messages")) throw new Error("Compiled MCP initialization failed");
  } finally { await mcp.close(); await transport.close(); }
  await owner!.request("/v1/shutdown", { method: "POST" });
  if (await daemon.exited !== 0) throw new Error("Compiled daemon shutdown failed");
  if (await native.exited !== 0) throw new Error("Compiled native host did not release its dead socket/Chrome port");
  const start = Bun.spawnSync([executable, "daemon", "start", "--port", "0"], { env });
  if (start.exitCode !== 0) throw new Error("Detached binary startup failed");
  detachedOwner = await BridgeClient.localOwner(paths.stateDir);
  await detachedOwner.status();
  const doctor = Bun.spawnSync([executable, "doctor"], { env });
  if (doctor.exitCode !== 0 || !JSON.parse(doctor.stdout.toString()).compiled) throw new Error("Compiled installer/runtime mode not detected");
  const stopped = Bun.spawnSync([executable, "daemon", "stop"], { env });
  if (stopped.exitCode !== 0) throw new Error("Compiled stop command failed");
  // stop must finish cleanup, not merely acknowledge and race the next start.
  try { await readFile(join(paths.stateDir, "daemon.json")); throw new Error("Stop returned before discovery cleanup"); }
  catch (error: any) { if (error.code !== "ENOENT") throw error; }
  console.log("PASS: compiled foreground/detached daemon, native framing, chat lifecycle/notification commands and replay suppression, compiled mode/runtime identity, MCP stdio and Node SDK subscription cancellation; synthetic isolated state only.");
} finally {
  await detachedOwner?.request("/v1/shutdown", { method: "POST" }).catch(() => {});
  native?.kill(); terminal?.kill(); daemon.kill();
  await Promise.all([native?.exited, terminal?.exited, daemon.exited]);
  await rm(dir, { recursive: true, force: true });
}
