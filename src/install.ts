import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HOST_NAME } from "./shared.ts";

const extensionId = process.argv[2];
if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) {
  console.error("Usage: bun run install-host -- <chrome-extension-id>");
  console.error("Load the unpacked extension first, then copy its ID from chrome://extensions.");
  process.exit(2);
}
const bun = process.execPath;
const root = resolve(import.meta.dir, "..");
const stateDir = join(homedir(), ".local", "share", "fbterm");
const chromeManifestDir = join(homedir(), ".config", "google-chrome", "NativeMessagingHosts");
const configPath = join(stateDir, "config.json");
const hostPath = join(stateDir, "native-host");
const manifestPath = join(chromeManifestDir, `${HOST_NAME}.json`);

await mkdir(stateDir, { recursive: true, mode: 0o700 });
await chmod(stateDir, 0o700);
await mkdir(chromeManifestDir, { recursive: true, mode: 0o700 });
const oldConfig: unknown = await readFile(configPath, "utf8").then(text => JSON.parse(text)).catch(() => undefined);
const oldExtensionId = oldConfig && typeof oldConfig === "object" && "extensionId" in oldConfig && typeof oldConfig.extensionId === "string" ? oldConfig.extensionId : undefined;
if (oldExtensionId && oldExtensionId !== extensionId) throw new Error(`A different extension ID is already configured (${oldExtensionId}). Remove the old extension or rerun setup with its ID.`);
await writeFile(configPath, `${JSON.stringify({ extensionId }, null, 2)}\n`, { mode: 0o600 });
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const launcher = `#!/bin/sh\nexec ${shellQuote(bun)} ${shellQuote(join(root, "src", "native-host.ts"))} "$@"\n`;
await writeFile(hostPath, launcher, { mode: 0o700 });
await chmod(hostPath, 0o700);
const manifest = {
  name: HOST_NAME,
  description: "Local Messenger terminal bridge",
  path: hostPath,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`],
};
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
await chmod(manifestPath, 0o600);
console.log(`Installed native messaging host: ${manifestPath}`);
console.log(`Extension origin allowlisted: chrome-extension://${extensionId}/`);
console.log("Next: run `bun run start`, then reload the Messenger tab.");
