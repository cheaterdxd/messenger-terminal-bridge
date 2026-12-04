import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { HOST_NAME } from "./shared.ts";
import { getBridgePaths, makeHostLauncher, WINDOWS_REGISTRY_KEY } from "./platform.ts";

export async function installHost(extensionId: string, options: { binaryDirectory?: string } = {}) {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error("Supply the exact 32-character extension ID from chrome://extensions.");
  const { isWindows, stateDir, configPath, hostPath, manifestPath } = getBridgePaths();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (!isWindows) await chmod(stateDir, 0o700);
  await mkdir(dirname(manifestPath), { recursive: true, mode: 0o700 });
  let oldConfig: any;
  try { oldConfig = JSON.parse(await readFile(configPath, "utf8")); }
  catch (error: any) { if (error.code !== "ENOENT") throw new Error("Existing host config is invalid; inspect it rather than overwriting it."); }
  if (oldConfig?.extensionId && oldConfig.extensionId !== extensionId) throw new Error("A different extension ID is already registered. Uninstall that registration before replacing it.");
  let installedHost = hostPath;
  if (options.binaryDirectory) {
    const bin = join(stateDir, "bin");
    await mkdir(bin, { recursive: true, mode: 0o700 });
    for (const name of [isWindows ? "fbterm.exe" : "fbterm", isWindows ? "fbterm-native-host.exe" : "fbterm-native-host"]) {
      const source = join(options.binaryDirectory, name);
      const destination = join(bin, name);
      const normalized = (path: string) => isWindows ? resolve(path).toLowerCase() : resolve(path);
      if (normalized(source) !== normalized(destination)) await copyFile(source, destination);
      if (!isWindows) await chmod(destination, 0o700);
    }
    installedHost = join(bin, isWindows ? "fbterm-native-host.exe" : "fbterm-native-host");
    console.log(`Installed binaries under ${bin}. Add this directory to PATH manually if desired.`);
  } else {
    const launcher = makeHostLauncher(isWindows, process.execPath, resolve(import.meta.dir, "native-host.ts"));
    await writeFile(hostPath, launcher, { mode: 0o700 });
    if (!isWindows) await chmod(hostPath, 0o700);
  }
  await writeFile(configPath, JSON.stringify({ extensionId }, null, 2) + "\n", { mode: 0o600 });
  await writeFile(manifestPath, JSON.stringify({ name: HOST_NAME, description: "Local Messenger bridge", path: installedHost, type: "stdio", allowed_origins: [`chrome-extension://${extensionId}/`] }, null, 2) + "\n", { mode: 0o600 });
  if (!isWindows) await chmod(manifestPath, 0o600);
  if (isWindows) {
    const result = Bun.spawnSync(["reg.exe", "add", WINDOWS_REGISTRY_KEY, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"]);
    if (result.exitCode !== 0) throw new Error("Failed to register the native host in HKCU.");
  }
  console.log(`Installed native host: ${manifestPath}\nNext: start the daemon, open chat, and reload Messenger.`);
}
if (import.meta.main) await installHost(process.argv[2] || "");
