import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BridgeClient } from "../src/client.ts";
import { startDaemon } from "../src/daemon.ts";
import { getBridgePaths, makeHostLauncher } from "../src/platform.ts";
import { HOST_NAME } from "../src/shared.ts";
import { extensionIdFromKey, inspectLinuxInstall, prepareLinuxExtension, unregisterLinuxHost } from "./setup-linux.ts";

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

async function oldRegistration(home: string, extensionId = "a".repeat(32), compiled = false) {
  const paths = getBridgePaths("linux", home);
  await mkdir(paths.stateDir, { recursive: true });
  await mkdir(dirname(paths.manifestPath), { recursive: true });
  await writeFile(paths.configPath, JSON.stringify({ extensionId }));
  await writeFile(paths.manifestPath, JSON.stringify({
    name: HOST_NAME, type: "stdio", path: compiled ? join(paths.stateDir, "bin/fbterm-native-host") : paths.hostPath,
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }));
  if (!compiled) await writeFile(paths.hostPath, makeHostLauncher(false, "/synthetic/bun ' must-not-execute", "/synthetic/repo ' with $cash/src/native-host.ts"));
  return paths;
}

test("preflight accepts a verified manual registration and cleanup removes only its host files", async () => {
  await fixture(async (home, source) => {
    const paths = await oldRegistration(home);
    const config = await readFile(paths.configPath, "utf8");
    const host = await readFile(paths.manifestPath, "utf8");
    const launcher = await readFile(paths.hostPath, "utf8");
    await writeFile(join(paths.stateDir, "owner-token"), "PRIVATE_SYNTHETIC_TOKEN");
    await writeFile(join(paths.stateDir, "clients.json"), "PRIVATE_SYNTHETIC_CLIENTS");
    const otherHost = join(dirname(paths.manifestPath), "com.other.synthetic.json");
    await writeFile(otherHost, "unrelated registration");
    expect((await inspectLinuxInstall(home)).registeredExtensionId).toBe("a".repeat(32));
    expect(await readFile(paths.configPath, "utf8")).toBe(config);
    const removed = await unregisterLinuxHost(home);
    expect(removed.previousExtensionId).toBe("a".repeat(32));
    expect(await Bun.file(paths.configPath).exists()).toBe(false);
    expect(await Bun.file(paths.manifestPath).exists()).toBe(false);
    expect(await Bun.file(paths.hostPath).exists()).toBe(false);
    expect(await readFile(join(removed.backupDirectory!, "config.json"), "utf8")).toBe(config);
    expect(await readFile(join(removed.backupDirectory!, `${HOST_NAME}.json`), "utf8")).toBe(host);
    expect(await readFile(join(removed.backupDirectory!, "native-host"), "utf8")).toBe(launcher);
    expect(await readFile(join(paths.stateDir, "owner-token"), "utf8")).toBe("PRIVATE_SYNTHETIC_TOKEN");
    expect(await readFile(join(paths.stateDir, "clients.json"), "utf8")).toBe("PRIVATE_SYNTHETIC_CLIENTS");
    expect(await readFile(otherHost, "utf8")).toBe("unrelated registration");
    const prepared = await prepareLinuxExtension(source, home);
    expect(prepared.extensionId).toMatch(/^[a-p]{32}$/);
  });
});

test("extension replacement alone never bypasses existing daemon discovery", async () => {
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
    try { await unregisterLinuxHost(home); }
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
    await writeFile(join(extension, "manifest.json"), JSON.stringify({ manifest_version: 3, key: "bm90IGEgREVSIHB1YmxpYyBrZXk=" }));
    await expect(inspectLinuxInstall(home)).rejects.toThrow("Invalid installed extension public key");
    expect(() => extensionIdFromKey("not base64!")).toThrow("Invalid installed extension public key");
  });
});

test("cleanup is repeatable and keeps a quick installation's public key and scoped credentials", async () => {
  await fixture(async (home, source) => {
    expect((await unregisterLinuxHost(home)).backupDirectory).toBeUndefined();
    const first = await prepareLinuxExtension(source, home);
    const paths = await oldRegistration(home, first.extensionId, true);
    await mkdir(join(paths.stateDir, "bin"));
    await writeFile(join(paths.stateDir, "bin/fbterm-native-host"), "synthetic binary; must not execute");
    const credentials = JSON.stringify([{ id: "synthetic-client", hash: "PRIVATE_SYNTHETIC_HASH", scopes: ["read"] }]);
    await writeFile(join(paths.stateDir, "clients.json"), credentials);
    await unregisterLinuxHost(home);
    expect((await unregisterLinuxHost(home)).backupDirectory).toBeUndefined();
    const second = await prepareLinuxExtension(source, home);
    expect(second.extensionId).toBe(first.extensionId);
    expect(second.key).toBe(first.key);
    expect(await readFile(join(paths.stateDir, "clients.json"), "utf8")).toBe(credentials);
    expect(await readFile(join(paths.stateDir, "bin/fbterm-native-host"), "utf8")).toBe("synthetic binary; must not execute");
  });
});

test("a verified live daemon is stopped through its API and releases native clients before cleanup", async () => {
  await fixture(async (home, source) => {
    const paths = await oldRegistration(home);
    const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\fbterm-install-${randomUUID()}` : paths.socketPath;
    const daemon = await startDaemon({ stateDir: paths.stateDir, socketPath, port: 0 });
    const client = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
    const scoped = await client.createToken("Synthetic installer fixture", ["read"]);
    const credentials = await readFile(join(paths.stateDir, "clients.json"), "utf8");
    const socket = createConnection(socketPath);
    socket.on("error", () => {});
    socket.resume();
    try {
      await once(socket, "connect");
      const closed = once(socket, "close");
      const removed = await unregisterLinuxHost(home);
      await closed;
      expect(removed.previousExtensionId).toBe("a".repeat(32));
      expect(await Bun.file(join(paths.stateDir, "daemon.json")).exists()).toBe(false);
      expect(await Bun.file(paths.configPath).exists()).toBe(false);
      expect(await readFile(join(paths.stateDir, "owner-token"), "utf8")).toBe(daemon.ownerToken + "\n");
      expect(await readFile(join(paths.stateDir, "clients.json"), "utf8")).toBe(credentials);
      expect(credentials).toContain(scoped.id);
      expect((await prepareLinuxExtension(source, home)).extensionId).toMatch(/^[a-p]{32}$/);
    } finally { socket.destroy(); await daemon.close(); }
  });
});

test("unrecognized or inconsistent host registrations and launchers are left untouched", async () => {
  for (const invalid of [
    { name: "com.other.synthetic" },
    { path: "/some/other/host" },
    { type: "other" },
    { allowed_origins: ["chrome-extension://" + "b".repeat(32) + "/"] },
    { allowed_origins: ["chrome-extension://" + "a".repeat(32) + "/", "chrome-extension://" + "b".repeat(32) + "/"] },
  ]) {
    await fixture(async (home) => {
      const paths = await oldRegistration(home);
      const host = JSON.stringify({ ...JSON.parse(await readFile(paths.manifestPath, "utf8")), ...invalid });
      await writeFile(paths.manifestPath, host);
      await expect(unregisterLinuxHost(home)).rejects.toThrow("Cannot verify the existing native-host manifest");
      expect(await readFile(paths.manifestPath, "utf8")).toBe(host);
      expect(await Bun.file(paths.configPath).exists()).toBe(true);
      expect(await Bun.file(paths.hostPath).exists()).toBe(true);
    });
  }
  for (const launcher of ["PRIVATE_SYNTHETIC_UNKNOWN_LAUNCHER", '#!/bin/sh\nexec /unknown-command ; # native-host.ts "$@"\n']) {
    await fixture(async (home) => {
      const paths = await oldRegistration(home);
      await writeFile(paths.hostPath, launcher);
      await expect(unregisterLinuxHost(home)).rejects.toThrow("Cannot verify the existing fbterm source launcher");
      expect(await readFile(paths.hostPath, "utf8")).toBe(launcher);
      expect(await Bun.file(paths.configPath).exists()).toBe(true);
    });
  }
  await fixture(async (home) => {
    const paths = await oldRegistration(home);
    const config = JSON.stringify({ extensionId: "a".repeat(32), unexpected: "PRIVATE_SYNTHETIC_TOKEN" });
    await writeFile(paths.configPath, config);
    await expect(unregisterLinuxHost(home)).rejects.toThrow("Cannot verify the existing fbterm extension-ID configuration");
    expect(await readFile(paths.configPath, "utf8")).toBe(config);
    expect(await Bun.file(paths.manifestPath).exists()).toBe(true);
  });
});

test("unverified daemon credentials or non-owner responses never trigger shutdown or unregister", async () => {
  for (const validToken of [false, true]) {
    await fixture(async (home) => {
      const paths = await oldRegistration(home);
      const requests: string[] = [];
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        requests.push(request.method + " " + new URL(request.url).pathname);
        return Response.json({ version: 1, principal: { id: "synthetic-client", admin: false } });
      } });
      const discovery = JSON.stringify({ version: 1, url: server.url.origin, token: "a".repeat(64), pid: process.pid });
      await writeFile(join(paths.stateDir, "owner-token"), (validToken ? "a" : "b").repeat(64));
      await writeFile(join(paths.stateDir, "daemon.json"), discovery);
      try {
        await expect(unregisterLinuxHost(home)).rejects.toThrow(validToken ? "Cannot verify/stop" : "Cannot verify existing daemon discovery");
        expect(requests).toEqual(validToken ? ["GET /v1/status"] : []);
        expect(await readFile(join(paths.stateDir, "daemon.json"), "utf8")).toBe(discovery);
        expect(await Bun.file(paths.configPath).exists()).toBe(true);
        expect(await Bun.file(paths.manifestPath).exists()).toBe(true);
      } finally { server.stop(true); }
    });
  }
});

test("discovery changes during authentication prevent the shutdown request", async () => {
  await fixture(async (home) => {
    const paths = await oldRegistration(home);
    const token = "a".repeat(64);
    const requests: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      requests.push(request.method + " " + new URL(request.url).pathname);
      await writeFile(join(paths.stateDir, "daemon.json"), "{\"changed\":true}");
      return Response.json({ version: 1, principal: { id: "owner", admin: true } });
    } });
    await writeFile(join(paths.stateDir, "owner-token"), token);
    await writeFile(join(paths.stateDir, "daemon.json"), JSON.stringify({ version: 1, url: server.url.origin, token, pid: process.pid }));
    try {
      await expect(unregisterLinuxHost(home)).rejects.toThrow("Cannot verify/stop");
      expect(requests).toEqual(["GET /v1/status"]);
      expect(await Bun.file(paths.configPath).exists()).toBe(true);
      expect(await Bun.file(paths.manifestPath).exists()).toBe(true);
    } finally { server.stop(true); }
  });
});

test("stale discovery and unverified native endpoints are not deleted to force an install", async () => {
  await fixture(async (home) => {
    const paths = await oldRegistration(home);
    const token = "a".repeat(64);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const url = server.url.origin;
    server.stop(true);
    const discovery = JSON.stringify({ version: 1, url, token, pid: process.pid });
    await writeFile(join(paths.stateDir, "owner-token"), token);
    await writeFile(join(paths.stateDir, "daemon.json"), discovery);
    await expect(unregisterLinuxHost(home)).rejects.toThrow("Cannot verify/stop");
    expect(await readFile(join(paths.stateDir, "daemon.json"), "utf8")).toBe(discovery);
    expect(await Bun.file(paths.configPath).exists()).toBe(true);
    await rm(join(paths.stateDir, "daemon.json"));
    await writeFile(paths.socketPath, "synthetic unverified endpoint");
    await expect(unregisterLinuxHost(home)).rejects.toThrow("native endpoint remains");
    expect(await readFile(paths.socketPath, "utf8")).toBe("synthetic unverified endpoint");
    expect(await Bun.file(paths.configPath).exists()).toBe(true);
  });
});

test.skipIf(process.platform === "win32")("symlinked registration files are not followed or removed", async () => {
  await fixture(async (home) => {
    const paths = await oldRegistration(home);
    const target = join(home, "unrelated-config.json");
    const original = await readFile(paths.configPath, "utf8");
    await writeFile(target, original);
    await rm(paths.configPath);
    await symlink(target, paths.configPath);
    await expect(unregisterLinuxHost(home)).rejects.toThrow("user-owned regular file");
    expect(await readFile(target, "utf8")).toBe(original);
    expect(await readFile(paths.configPath, "utf8")).toBe(original);
    expect(await Bun.file(paths.manifestPath).exists()).toBe(true);
  });
});
