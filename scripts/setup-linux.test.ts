import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBridgePaths } from "../src/platform.ts";
import { extensionIdFromKey, inspectLinuxInstall, prepareLinuxExtension } from "./setup-linux.ts";

async function fixture(run: (home: string, source: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "fbterm-linux-setup-"));
  const home = join(directory, "home with spaces");
  const source = join(directory, "built-extension");
  await mkdir(home);
  await mkdir(source);
  await writeFile(join(source, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Synthetic install fixture", version: "0.2.0", permissions: ["nativeMessaging"] }));
  await writeFile(join(source, "content.js"), "// synthetic fixture\n");
  try { await run(home, source); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test("quick setup assigns a public key only to the permanent installed copy", async () => {
  await fixture(async (home, source) => {
    const original = await readFile(join(source, "manifest.json"), "utf8");
    const result = await prepareLinuxExtension(source, home);
    const installed = JSON.parse(await readFile(join(result.extensionDirectory, "manifest.json"), "utf8"));
    expect(installed.permissions).toEqual(["nativeMessaging"]);
    expect(installed.key).toBe(result.key);
    expect(result.extensionId).toMatch(/^[a-p]{32}$/);
    expect(extensionIdFromKey(installed.key)).toBe(result.extensionId);
    expect(await readFile(join(source, "manifest.json"), "utf8")).toBe(original);
    expect(result.backupDirectory).toBeUndefined();
    expect(await readFile(join(result.extensionDirectory, "content.js"), "utf8")).toBe("// synthetic fixture\n");
  });
});

test("reinstall keeps the extension ID and credentials while replacing old files", async () => {
  await fixture(async (home, source) => {
    const first = await prepareLinuxExtension(source, home);
    await writeFile(first.paths.configPath, JSON.stringify({ extensionId: first.extensionId }));
    const tokenPath = join(first.paths.stateDir, "owner-token");
    await writeFile(tokenPath, "PRIVATE_SYNTHETIC_TOKEN");
    await writeFile(join(first.extensionDirectory, "obsolete.js"), "old fixture");
    await writeFile(join(source, "content.js"), "// updated fixture\n");
    const second = await prepareLinuxExtension(source, home);
    expect(second.extensionId).toBe(first.extensionId);
    expect(second.key).toBe(first.key);
    expect(await readFile(tokenPath, "utf8")).toBe("PRIVATE_SYNTHETIC_TOKEN");
    expect(JSON.parse(await readFile(first.paths.configPath, "utf8"))).toEqual({ extensionId: first.extensionId });
    expect(await Bun.file(join(second.extensionDirectory, "obsolete.js")).exists()).toBe(false);
    expect(await readFile(join(second.backupDirectory!, "obsolete.js"), "utf8")).toBe("old fixture");
    expect(await readFile(join(second.extensionDirectory, "content.js"), "utf8")).toBe("// updated fixture\n");
  });
});

test("a foreign manual registration is rejected before creating an extension", async () => {
  await fixture(async (home, source) => {
    const paths = getBridgePaths("linux", home);
    await mkdir(paths.stateDir, { recursive: true });
    const original = JSON.stringify({ extensionId: "a".repeat(32) });
    await writeFile(paths.configPath, original);
    await expect(prepareLinuxExtension(source, home)).rejects.toThrow("different extension");
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
    expect(await Bun.file(join(paths.stateDir, "extension/manifest.json")).exists()).toBe(false);
  });
});

test("running or stale discovery is preserved and blocks installation", async () => {
  await fixture(async (home, source) => {
    const paths = getBridgePaths("linux", home);
    await mkdir(paths.stateDir, { recursive: true });
    const discovery = join(paths.stateDir, "daemon.json");
    const original = '{"token":"PRIVATE_SYNTHETIC_TOKEN"}';
    await writeFile(discovery, original);
    await expect(prepareLinuxExtension(source, home)).rejects.toThrow("Stop the daemon first");
    expect(await readFile(discovery, "utf8")).toBe(original);
    expect(await Bun.file(join(paths.stateDir, "extension/manifest.json")).exists()).toBe(false);
  });
});

test("malformed existing state omits its payload and is not overwritten", async () => {
  await fixture(async (home, source) => {
    const paths = getBridgePaths("linux", home);
    await mkdir(paths.stateDir, { recursive: true });
    const original = '{"token":"PRIVATE_SYNTHETIC_TOKEN",';
    await writeFile(paths.configPath, original);
    let message = "";
    try { await prepareLinuxExtension(source, home); }
    catch (error: any) { message = error.message; }
    expect(message).toContain("payload omitted");
    expect(message).not.toContain("PRIVATE_SYNTHETIC_TOKEN");
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
  });
});

test("invalid installed keys fail closed instead of silently changing identity", async () => {
  await fixture(async (home) => {
    const paths = getBridgePaths("linux", home);
    const extension = join(paths.stateDir, "extension");
    await mkdir(extension, { recursive: true });
    await writeFile(join(extension, "manifest.json"), JSON.stringify({ key: "bm90IGEgREVSIHB1YmxpYyBrZXk=" }));
    await expect(inspectLinuxInstall(home)).rejects.toThrow("Invalid installed extension public key");
    expect(() => extensionIdFromKey("not base64!")).toThrow("Invalid installed extension public key");
  });
});
