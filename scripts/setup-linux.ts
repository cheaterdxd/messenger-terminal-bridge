import { createHash, createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { access, cp, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BridgeClient } from "../src/client.ts";
import { getBridgePaths } from "../src/platform.ts";
import { HOST_NAME } from "../src/shared.ts";
import { linuxProcessGone, recoverLinuxEndpoint, type LinuxEndpointOptions } from "./linux-endpoint.ts";

// Chrome hashes the DER public key, takes 128 bits, then maps hex digits to a-p.
// https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/id_util.cc
export function extensionIdFromKey(key: string): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key)) throw new Error("Invalid installed extension public key.");
  const der = Buffer.from(key, "base64");
  if (der.toString("base64") !== key) throw new Error("Invalid installed extension public key.");
  try { createPublicKey({ key: der, format: "der", type: "spki" }); }
  catch { throw new Error("Invalid installed extension public key."); }
  return [...createHash("sha256").update(der).digest("hex").slice(0, 32)]
    .map(digit => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function optionalFile(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) {
      throw new Error(`Cannot verify a user-owned regular file at ${path}; nothing was removed.`);
    }
    if (stat.size > 64 * 1024) throw new Error(`Unexpected oversized installation file at ${path}; nothing was removed.`);
    return await readFile(path, "utf8");
  } catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
}

function parseObject(text: string, path: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error(`Invalid existing JSON at ${path}; inspect it before installing (payload omitted).`); }
}

async function optionalJson(path: string) {
  const text = await optionalFile(path);
  return text === undefined ? undefined : parseObject(text, path);
}

async function verifyDirectory(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
      throw new Error(`Cannot verify a user-owned installation directory at ${path}; nothing was removed.`);
    }
  } catch (error: any) { if (error.code !== "ENOENT") throw error; }
}

type RegistrationFile = { path: string; text: string };

// Read-only preflight accepts a verified older ID; migration happens only after
// a successful build, under the final installation lock. Never run old launchers.
export async function inspectLinuxInstall(home: string) {
  const paths = getBridgePaths("linux", home);
  const extensionDirectory = join(paths.stateDir, "extension");
  await verifyDirectory(paths.stateDir);
  await verifyDirectory(extensionDirectory);
  const manifest = await optionalJson(join(extensionDirectory, "manifest.json"));
  if (manifest && (manifest.manifest_version !== 3 || typeof manifest.key !== "string")) {
    throw new Error("Cannot verify the existing installed extension/public key; nothing was removed.");
  }
  const key = typeof manifest?.key === "string" ? manifest.key : undefined;
  const extensionId = key === undefined ? undefined : extensionIdFromKey(key);
  const registrationFiles: RegistrationFile[] = [];
  for (const path of [paths.configPath, paths.manifestPath, paths.hostPath]) {
    const text = await optionalFile(path);
    if (text !== undefined) registrationFiles.push({ path, text });
  }
  const configText = registrationFiles.find(file => file.path === paths.configPath)?.text;
  const config = configText === undefined ? undefined : parseObject(configText, paths.configPath);
  if (config && (typeof config.extensionId !== "string" || !/^[a-p]{32}$/.test(config.extensionId)
    || Object.keys(config).some(key => key !== "extensionId"))) {
    throw new Error("Cannot verify the existing fbterm extension-ID configuration; nothing was removed (payload omitted).");
  }
  let registeredExtensionId = config?.extensionId as string | undefined;
  const hostText = registrationFiles.find(file => file.path === paths.manifestPath)?.text;
  if (hostText !== undefined) {
    const host = parseObject(hostText, paths.manifestPath);
    const origin = Array.isArray(host.allowed_origins) && host.allowed_origins.length === 1 ? host.allowed_origins[0] : undefined;
    const id = typeof origin === "string" ? /^chrome-extension:\/\/([a-p]{32})\/$/.exec(origin)?.[1] : undefined;
    if (host.name !== HOST_NAME || host.type !== "stdio" || typeof host.path !== "string"
      || ![paths.hostPath, join(paths.stateDir, "bin/fbterm-native-host")].includes(host.path)
      || !id || (registeredExtensionId !== undefined && id !== registeredExtensionId)) {
      throw new Error("Cannot verify the existing native-host manifest as this user's fbterm registration; nothing was removed (payload omitted).");
    }
    registeredExtensionId = id;
  }
  const launcher = registrationFiles.find(file => file.path === paths.hostPath)?.text;
  let source: LinuxEndpointOptions["source"];
  if (launcher !== undefined) {
    const match = /^#!\/bin\/sh\nexec ('(?:[^'\r\n]|'\\'')*') ('(?:[^'\r\n]|'\\'')*') "\$@"\n$/.exec(launcher);
    const unquote = (value: string) => value.slice(1, -1).replaceAll("'\\''", "'");
    if (!match || !unquote(match[1]).startsWith("/") || !unquote(match[2]).startsWith("/") || !unquote(match[2]).endsWith("/src/native-host.ts")) {
      throw new Error("Cannot verify the existing fbterm source launcher; nothing was removed (payload omitted).");
    }
    source = { runtime: unquote(match[1]), directory: dirname(dirname(unquote(match[2]))) };
  }
  const daemonPresent = await optionalFile(join(paths.stateDir, "daemon.json")) !== undefined;
  return { paths, extensionDirectory, key, extensionId, registrationFiles, registeredExtensionId, daemonPresent, source };
}

async function stopLinuxDaemon(home: string, source: LinuxEndpointOptions["source"]) {
  const paths = getBridgePaths("linux", home);
  const discoveryPath = join(paths.stateDir, "daemon.json");
  const original = await optionalFile(discoveryPath);
  let expectedPid: number | undefined;
  if (original !== undefined) {
    const discovery = parseObject(original, discoveryPath);
    const owner = (await optionalFile(join(paths.stateDir, "owner-token")))?.trim();
    if (discovery.version !== 1 || !Number.isSafeInteger(discovery.pid) || Number(discovery.pid) <= 0
      || typeof discovery.url !== "string" || typeof discovery.token !== "string"
      || !owner || !/^[a-f0-9]{64}$/.test(owner) || discovery.token !== owner) {
      throw new Error("Cannot verify existing daemon discovery against the saved owner credential; nothing was removed (payload omitted).");
    }
    expectedPid = Number(discovery.pid);
    const cannotStop = "Cannot verify/stop the existing fbterm daemon. Registration was not removed (payload omitted).";
    let client: BridgeClient;
    try { client = new BridgeClient({ url: discovery.url, token: owner }); }
    catch { throw new Error(cannotStop); }
    const recheck = async () => {
      const current = await optionalFile(discoveryPath);
      if ((current !== undefined && current !== original) || (await optionalFile(join(paths.stateDir, "owner-token")))?.trim() !== owner) {
        throw new Error("Daemon discovery/credential changed during shutdown; installation stopped before unregistering.");
      }
    };
    const recover = async () => {
      try {
        await recheck();
        await recoverLinuxEndpoint({ ...paths, source, expectedPid: Number(discovery.pid), beforeChange: recheck });
        if (!await linuxProcessGone(Number(discovery.pid))) throw new Error("The discovered process is still alive and could not be stopped as a verified fbterm listener.");
        await recheck();
        if (await optionalFile(discoveryPath) === original) await unlink(discoveryPath);
        console.log("Recovered stopped fbterm discovery. Owner/scoped credentials were retained.");
      } catch (error: any) { throw new Error(`${cannotStop} ${error.message}`); }
    };
    let status: any;
    try { status = await client.request("/v1/status", { signal: AbortSignal.timeout(3_000) }); }
    catch (error: any) {
      // Authentication failures, redirects and malformed replies are not proof
      // of a dead daemon. Only transport failure permits verified OS recovery.
      const transport = ["AbortError", "TimeoutError"].includes(error.name)
        || ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ConnectionRefused", "ConnectionClosed"].includes(error.code || error.cause?.code);
      if (!transport) throw new Error(cannotStop);
      await recover();
      return;
    }
    if (status?.version !== 1 || status.principal?.id !== "owner" || status.principal?.admin !== true) throw new Error(cannotStop);
    if (await optionalFile(discoveryPath) !== original || (await optionalFile(join(paths.stateDir, "owner-token")))?.trim() !== owner) throw new Error(cannotStop);
    console.log("Verified the existing fbterm daemon with the saved owner credential; stopping it...");
    try { await client.request("/v1/shutdown", { method: "POST", signal: AbortSignal.timeout(3_000) }); }
    catch { await recover(); return; }
    for (let attempt = 0; attempt < 50; attempt++) {
      const current = await optionalFile(discoveryPath);
      if (current === undefined) break;
      if (current !== original) throw new Error("Daemon discovery changed during shutdown; installation stopped before unregistering.");
      if (attempt === 49) { await recover(); return; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  await recoverLinuxEndpoint({ ...paths, source, expectedPid, beforeChange: async () => {
    if (await optionalFile(discoveryPath) !== undefined) throw new Error("Daemon discovery appeared during endpoint recovery; installation stopped.");
  } });
}

export async function unregisterLinuxHost(home: string) {
  const existing = await inspectLinuxInstall(home);
  await stopLinuxDaemon(home, existing.source);
  const current = await inspectLinuxInstall(home);
  if (current.daemonPresent || JSON.stringify(current.registrationFiles) !== JSON.stringify(existing.registrationFiles)) {
    throw new Error("Existing registration changed during verification; nothing was unregistered.");
  }
  if (!existing.registrationFiles.length) return { backupDirectory: undefined, previousExtensionId: undefined };
  await mkdir(existing.paths.stateDir, { recursive: true, mode: 0o700 });
  const backupDirectory = await mkdtemp(join(existing.paths.stateDir, ".registration-previous-"));
  try {
    for (const file of existing.registrationFiles) await writeFile(join(backupDirectory, basename(file.path)), file.text, { mode: 0o600, flag: "wx" });
    for (const file of existing.registrationFiles) {
      if (await optionalFile(file.path) !== file.text) throw new Error();
    }
    for (const file of existing.registrationFiles) await unlink(file.path);
  } catch {
    throw new Error(`Could not finish unregistering the verified fbterm host. Previous registration files retained at ${backupDirectory}; credentials were not removed.`);
  }
  console.log(`Verified and unregistered previous fbterm host${existing.registeredExtensionId ? ` (${existing.registeredExtensionId})` : ""}. Credentials and installed extension identity were retained.`);
  return { backupDirectory, previousExtensionId: existing.registeredExtensionId };
}

// File-only operation, also exercised with temporary homes on Windows.
// The source extension is untouched; only the installed copy receives a key.
export async function prepareLinuxExtension(sourceDirectory: string, home: string) {
  const existing = await inspectLinuxInstall(home);
  if (existing.daemonPresent) throw new Error("Stop the daemon first through verified setup before replacing extension files.");
  if (existing.registeredExtensionId && existing.registeredExtensionId !== existing.extensionId) {
    throw new Error("Run verified registration cleanup before replacing an older extension ID.");
  }
  const source = await optionalJson(join(sourceDirectory, "manifest.json"));
  if (source?.manifest_version !== 3) throw new Error("Missing/invalid built extension manifest.");
  const key = existing.key ?? generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  }).publicKey.toString("base64");
  const extensionId = extensionIdFromKey(key);
  await mkdir(existing.paths.stateDir, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(existing.paths.stateDir, ".extension-stage-"));
  let backupDirectory: string | undefined;
  try {
    await cp(sourceDirectory, stage, { recursive: true });
    await writeFile(join(stage, "manifest.json"), JSON.stringify({ ...source, key }, null, 2) + "\n", { mode: 0o600 });
    if (existing.key) {
      backupDirectory = join(existing.paths.stateDir, `.extension-previous-${randomUUID()}`);
      await rename(existing.extensionDirectory, backupDirectory);
    }
    try { await rename(stage, existing.extensionDirectory); }
    catch (error) {
      if (backupDirectory) await rename(backupDirectory, existing.extensionDirectory);
      throw error;
    }
    return { ...existing, key, extensionId, backupDirectory };
  } finally { await rm(stage, { recursive: true, force: true }); }
}

async function setup(startDaemon: boolean) {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Quick setup supports Linux x86_64 only.");
  if (process.getuid?.() === 0) throw new Error("Run quick setup as your desktop user, without sudo.");
  const home = homedir();
  const paths = getBridgePaths("linux", home);
  const distribution = resolve(import.meta.dir, "../dist/fbterm-linux-x64");
  for (const name of ["fbterm", "fbterm-native-host"]) await access(join(distribution, name), constants.X_OK);
  await inspectLinuxInstall(home);
  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  const lock = join(paths.stateDir, ".install-lock");
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error: any) {
    if (error.code === "EEXIST") throw new Error(`Another install may be running. Inspect ${lock} before retrying; do not remove a live install's lock.`);
    throw error;
  }
  let backupDirectory: string | undefined;
  let registrationBackupDirectory: string | undefined;
  try {
    if ((await optionalJson(join(distribution, "extension/manifest.json")))?.manifest_version !== 3) throw new Error("Missing/invalid built extension manifest.");
    const removed = await unregisterLinuxHost(home);
    registrationBackupDirectory = removed.backupDirectory;
    const prepared = await prepareLinuxExtension(join(distribution, "extension"), home);
    backupDirectory = prepared.backupDirectory;
    if (removed.previousExtensionId && removed.previousExtensionId !== prepared.extensionId) {
      console.log("The previous extension ID is no longer registered. Disable/remove that old extension in Chrome and load the installed directory printed below.");
    }
    const installedBinary = join(paths.stateDir, "bin/fbterm");
    const run = (binary: string, args: string[]) => {
      const result = Bun.spawnSync([binary, ...args], { stdout: "inherit", stderr: "inherit" });
      if (result.exitCode !== 0) throw new Error(`Command failed: ${args.join(" ")}. Installation may be partial; inspect the error and rerun after fixing it.`);
    };
    run(join(distribution, "fbterm"), ["install", prepared.extensionId]);
    if (startDaemon) run(installedBinary, ["daemon", "start"]);
    if (backupDirectory) await rm(backupDirectory, { recursive: true, force: true });
    backupDirectory = undefined;
    if (registrationBackupDirectory) await rm(registrationBackupDirectory, { recursive: true, force: true });
    registrationBackupDirectory = undefined;
    console.log(`\nInstalled for this user. ${startDaemon ? "Daemon started." : "Daemon was not started."}\n\n1. Open chrome://extensions, enable Developer mode, choose Load unpacked:\n   ${prepared.extensionDirectory}\n2. Open/reload Messenger.\n3. Run in your terminal:\n   ${shellQuote(installedBinary)} ${startDaemon ? "chat" : "daemon start"}\n${startDaemon ? "" : `   ${shellQuote(installedBinary)} chat\n`}\nExtension ID (already registered): ${prepared.extensionId}\nKeep the installed extension directory. No PATH/profile, browser settings, boot service, or message sends were changed.`);
  } finally {
    if (registrationBackupDirectory) console.error(`Previous registration files retained at ${registrationBackupDirectory}; installation did not complete.`);
    if (backupDirectory) console.error(`Previous extension files retained at ${backupDirectory}; installation did not complete.`);
    await rm(lock, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => !["--check", "--no-start"].includes(arg))) throw new Error("Unknown setup option.");
    if (args.includes("--check")) {
      if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Quick setup supports Linux x86_64 only.");
      await inspectLinuxInstall(homedir());
    } else await setup(!args.includes("--no-start"));
  } catch (error: any) {
    console.error(`Linux setup failed: ${error.message}`);
    process.exitCode = 1;
  }
}
