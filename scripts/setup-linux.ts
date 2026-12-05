import { createHash, createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getBridgePaths } from "../src/platform.ts";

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

async function optionalJson(path: string): Promise<any | undefined> {
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error(`Invalid existing JSON at ${path}; inspect it before installing (payload omitted).`); }
}

export async function inspectLinuxInstall(home: string) {
  const paths = getBridgePaths("linux", home);
  try {
    await access(join(paths.stateDir, "daemon.json"));
    throw new Error(`Existing daemon discovery found. Stop the daemon first: ${shellQuote(join(paths.stateDir, "bin/fbterm"))} daemon stop. If it is stale, inspect it with doctor; the installer will not delete it.`);
  } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  const extensionDirectory = join(paths.stateDir, "extension");
  const manifest = await optionalJson(join(extensionDirectory, "manifest.json"));
  const config = await optionalJson(paths.configPath);
  if (manifest && typeof manifest.key !== "string") throw new Error("The existing installed extension has no public key. Move it aside intentionally before quick installation.");
  const key: string | undefined = manifest?.key;
  const extensionId = key === undefined ? undefined : extensionIdFromKey(key);
  if (config && (!extensionId || config.extensionId !== extensionId)) {
    throw new Error("A different extension is already registered. Disable/remove the old extension and run uninstall-host --yes with your current CLI before quick installation. Credentials are retained; no registration was replaced.");
  }
  return { paths, extensionDirectory, key, extensionId };
}

// File-only operation, also exercised with temporary homes on Windows.
// The source extension is untouched; only the installed copy receives a key.
export async function prepareLinuxExtension(sourceDirectory: string, home: string) {
  const existing = await inspectLinuxInstall(home);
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
  try {
    const prepared = await prepareLinuxExtension(join(distribution, "extension"), home);
    backupDirectory = prepared.backupDirectory;
    const installedBinary = join(paths.stateDir, "bin/fbterm");
    const run = (binary: string, args: string[]) => {
      const result = Bun.spawnSync([binary, ...args], { stdout: "inherit", stderr: "inherit" });
      if (result.exitCode !== 0) throw new Error(`Command failed: ${args.join(" ")}. Installation may be partial; inspect the error and rerun after fixing it.`);
    };
    run(join(distribution, "fbterm"), ["install", prepared.extensionId]);
    if (startDaemon) run(installedBinary, ["daemon", "start"]);
    if (backupDirectory) await rm(backupDirectory, { recursive: true, force: true });
    backupDirectory = undefined;
    console.log(`\nInstalled for this user. ${startDaemon ? "Daemon started." : "Daemon was not started."}\n\n1. Open chrome://extensions, enable Developer mode, choose Load unpacked:\n   ${prepared.extensionDirectory}\n2. Open/reload Messenger.\n3. Run in your terminal:\n   ${shellQuote(installedBinary)} ${startDaemon ? "chat" : "daemon start"}\n${startDaemon ? "" : `   ${shellQuote(installedBinary)} chat\n`}\nExtension ID (already registered): ${prepared.extensionId}\nKeep the installed extension directory. No PATH/profile, browser settings, boot service, or message sends were changed.`);
  } finally {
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
