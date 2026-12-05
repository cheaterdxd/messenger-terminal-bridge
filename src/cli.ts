import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { writeFile, rm, access } from "node:fs/promises";
import { BridgeClient } from "./client.ts";
import { getBridgePaths, WINDOWS_REGISTRY_KEY } from "./platform.ts";
import { readConnection, validScopes } from "./daemon-config.ts";
import { installHost } from "./install.ts";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { summarizeHealth, type RuntimeHealth } from "./runtime-health.ts";
import type { Scope } from "./api-types.ts";

const compiled = Boolean((globalThis as any).__FBTERM_COMPILED__);
const args = process.argv.slice(2);
const flag = (name: string) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const owner = () => BridgeClient.localOwner();
const help = `FBTerm 0.2.0\n\n  fbterm daemon start|run|status|stop [--port 8765]\n  fbterm chat [--plain] [--bell]\n  fbterm doctor\n  fbterm install <chrome-extension-id>\n  fbterm uninstall-host --yes\n  fbterm token create --name TOOL --scopes read,open,draft,send [--output FILE]\n  fbterm token list|revoke <id>\n  fbterm mcp  (requires scoped FBTERM_TOKEN_FILE or FBTERM_TOKEN)\n\nStart daemon first; closing chat does not stop it. External sends require owner approval.\n`;

export async function main() {
  const command = args[0] || "chat";
  if (command === "--version" || command === "version") { console.log("0.2.0"); return; }
  if (["--help", "help"].includes(command)) { console.log(help); return; }
  if (command === "doctor") {
    const paths = getBridgePaths();
    let hostManifestPresent = false;
    let daemonReachable = false;
    let runtime: RuntimeHealth | undefined;
    try { await access(paths.manifestPath); hostManifestPresent = true; } catch {}
    try {
      const client = await owner(); await client.status(); daemonReachable = true;
      try { runtime = await client.health(); } catch { /* legacy daemon: unknown, not falsely compatible */ }
    } catch {}
    console.log(JSON.stringify({ version: RUNTIME_BUILD.version, compiled, platform: process.platform, stateDir: paths.stateDir,
      hostManifestPresent, daemonReachable, expected: RUNTIME_BUILD, runtime: runtime || null,
      guidance: daemonReachable ? summarizeHealth(runtime, RUNTIME_BUILD) : { line: "Daemon unavailable", action: "Start the daemon; do not delete an endpoint owned by another process.", warning: true } }));
    return;
  }
  if (command === "chat") { await import("./terminal.ts"); return; }
  if (command === "install") { await installHost(args[1] || "", compiled ? { binaryDirectory: dirname(process.execPath) } : {}); return; }
  if (command === "uninstall-host") {
    if (!args.includes("--yes")) throw new Error("Pass --yes to unregister the Chrome host. Stop the daemon and remove the extension first.");
    const paths = getBridgePaths();
    if (paths.isWindows) {
      const result = Bun.spawnSync(["reg.exe", "delete", WINDOWS_REGISTRY_KEY, "/f"]);
      if (result.exitCode !== 0) throw new Error("Could not remove host registry key; inspect it manually.");
    }
    for (const path of [paths.manifestPath, paths.configPath, paths.hostPath]) await rm(path, { force: true });
    console.log(`Host unregistered. Tokens/binaries remain under ${paths.stateDir}; after stopping all processes, remove that directory to erase the installation.`);
    return;
  }
  if (command === "daemon") {
    const action = args[1] || "run";
    if (action === "run") {
      const port = Number(flag("--port") ?? process.env.FBTERM_PORT ?? 8765);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
      await (await import("./daemon.ts")).runDaemon(port); return;
    }
    if (action === "status") { try { const client = await owner(); console.log(JSON.stringify({ url: client.url, ...await client.status() })); } catch { console.log("Daemon not running or discovery unavailable."); process.exitCode = 1; } return; }
    if (action === "stop") {
      const original = await readConnection();
      await new BridgeClient(original).request("/v1/shutdown", { method: "POST" });
      // Wait for endpoint/discovery cleanup before a subsequent start; the
      // HTTP acknowledgement is deliberately sent before shutdown finishes.
      for (let index = 0; index < 50; index++) {
        await Bun.sleep(100);
        try {
          const current = await readConnection();
          if (current.pid === original.pid && current.url === original.url) continue;
        } catch { /* old discovery removed after clean shutdown */ }
        console.log("Daemon stopped."); return;
      }
      throw new Error("Shutdown acknowledged but cleanup is not complete. Inspect the foreground daemon before restarting.");
    }
    if (action === "start") {
      try { await (await owner()).status(); console.log("Daemon is already running."); return; } catch {}
      const childArgs = compiled ? ["daemon", "run"] : [resolve(import.meta.dir, "cli.ts"), "daemon", "run"];
      if (flag("--port")) childArgs.push("--port", flag("--port")!);
      spawn(process.execPath, childArgs, { detached: true, stdio: "ignore", windowsHide: true }).unref();
      for (let index = 0; index < 50; index++) {
        await Bun.sleep(100);
        try { const client = await owner(); await client.status(); console.log(`Daemon started at ${client.url}.`); return; } catch {}
      }
      throw new Error("Daemon did not start. Use daemon run in the foreground to inspect endpoint/port conflicts.");
    }
    throw new Error("Use daemon start, run, status or stop");
  }
  if (command === "token") {
    const client = await owner();
    if (args[1] === "list") { console.log(JSON.stringify(await client.request("/v1/tokens"), null, 2)); return; }
    if (args[1] === "revoke" && args[2]) { await client.revokeToken(args[2]); console.log("Token revoked."); return; }
    if (args[1] === "create") {
      const scopes = (flag("--scopes") || "read").split(",");
      if (!validScopes(scopes)) throw new Error("Scopes must be a nonempty subset of read,open,draft,send");
      const credential = { url: client.url, ...await client.createToken(flag("--name") || "External tool", scopes as Scope[]) };
      const file = flag("--output");
      if (file) { await writeFile(file, JSON.stringify(credential, null, 2) + "\n", { mode: 0o600, flag: "wx" }); console.log(`Scoped credentials written to ${file}. Do not commit/share this file.`); }
      else console.log(JSON.stringify(credential));
      return;
    }
    throw new Error("Use token create, list or revoke");
  }
  if (command === "mcp") { await (await import("./mcp-server.ts")).runMcp(); return; }
  throw new Error(help);
}
if (import.meta.main) {
  try { await main(); } catch (error) { console.error(error instanceof Error ? error.message : "FBTerm failed"); process.exitCode = 1; }
}
