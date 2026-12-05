import { expect, test } from "bun:test";
import { mkdtemp, mkdir, lstat, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getBridgePaths, makeHostLauncher } from "../src/platform.ts";
import { HOST_NAME } from "../src/shared.ts";
import { recoverLinuxEndpoint } from "./linux-endpoint.ts";
import { unregisterLinuxHost } from "./setup-linux.ts";

const linux = test.skipIf(process.platform !== "linux");
const token = "a".repeat(64);

async function fixture(run: (value: Awaited<ReturnType<typeof prepare>>) => Promise<void>) {
  const value = await prepare();
  try { await run(value); }
  finally {
    for (const child of value.children) { if (child.exitCode === null) child.kill("SIGKILL"); await child.exited; }
    await rm(value.directory, { recursive: true, force: true });
  }
}

async function prepare() {
  const directory = await mkdtemp(join(tmpdir(), "fbterm-recover-"));
  const home = join(directory, "home ' $cash");
  const repo = join(directory, "source repo ' $cash");
  const paths = getBridgePaths("linux", home);
  await mkdir(paths.stateDir, { recursive: true });
  await mkdir(dirname(paths.manifestPath), { recursive: true });
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(paths.configPath, JSON.stringify({ extensionId: "a".repeat(32) }));
  await writeFile(paths.manifestPath, JSON.stringify({ name: HOST_NAME, type: "stdio", path: paths.hostPath, allowed_origins: [`chrome-extension://${"a".repeat(32)}/`] }));
  await writeFile(paths.hostPath, makeHostLauncher(false, process.execPath, join(repo, "src/native-host.ts")));
  await writeFile(join(paths.stateDir, "owner-token"), token + "\n");
  const credentials = '[{"id":"synthetic-scoped-client","hash":"PRIVATE_SYNTHETIC_HASH"}]\n';
  await writeFile(join(paths.stateDir, "clients.json"), credentials);
  const children: Bun.Subprocess<"ignore", "pipe", "pipe">[] = [];
  const spawn = async (options: { unknown?: boolean; ignoreTerm?: boolean; changeDiscovery?: boolean } = {}) => {
    const script = join(repo, "src", options.unknown ? "unrelated.ts" : "terminal.ts");
    await writeFile(script, `import {createServer} from "node:net";
import {writeFileSync} from "node:fs";
const server=createServer(socket=>socket.destroy());
process.on("SIGTERM",()=>{
  writeFileSync(${JSON.stringify(join(directory, "term-received"))}, "received");
  ${options.changeDiscovery ? `writeFileSync(${JSON.stringify(join(paths.stateDir, "daemon.json"))}, '{"changed":true}');` : ""}
  ${options.ignoreTerm ? "" : "server.close(()=>process.exit(0));"}
});
server.listen(${JSON.stringify(paths.socketPath)},()=>console.log("READY"));
`);
    const child = Bun.spawn([process.execPath, script], { cwd: repo, env: { ...process.env, HOME: home }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    children.push(child);
    const reader = child.stdout.getReader();
    try {
      const chunk = await reader.read();
      if (chunk.done || !Buffer.from(chunk.value).toString().includes("READY")) throw new Error("Synthetic Unix listener failed to start.");
    } finally { reader.releaseLock(); }
    return child;
  };
  const discovery = async (pid: number) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const url = server.url.origin;
    server.stop(true);
    const text = JSON.stringify({ version: 1, pid, token, url });
    await writeFile(join(paths.stateDir, "daemon.json"), text);
    return text;
  };
  const retained = async () => {
    expect(await readFile(join(paths.stateDir, "owner-token"), "utf8")).toBe(token + "\n");
    expect(await readFile(join(paths.stateDir, "clients.json"), "utf8")).toBe(credentials);
  };
  return { directory, home, repo, paths, children, spawn, discovery, retained };
}

linux("a real stale Unix socket left by SIGKILL is removed before unregistering", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    child.kill("SIGKILL");
    await child.exited;
    expect((await lstat(value.paths.socketPath)).isSocket()).toBe(true);
    const result = await unregisterLinuxHost(value.home);
    expect(result.backupDirectory).toBeDefined();
    expect(await Bun.file(value.paths.configPath).exists()).toBe(false);
    await expect(lstat(value.paths.socketPath)).rejects.toHaveProperty("code", "ENOENT");
    await value.retained();
  });
});

linux("dead discovery and its stale socket recover without executing old code", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    child.kill("SIGKILL");
    await child.exited;
    await value.discovery(child.pid);
    await unregisterLinuxHost(value.home);
    expect(await Bun.file(join(value.paths.stateDir, "daemon.json")).exists()).toBe(false);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(false);
    await expect(lstat(value.paths.socketPath)).rejects.toHaveProperty("code", "ENOENT");
    await value.retained();
  });
});

linux("a recognized legacy socket owner without discovery stops through SIGTERM", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    await unregisterLinuxHost(value.home);
    expect(await child.exited).toBe(0);
    expect(await readFile(join(value.directory, "term-received"), "utf8")).toBe("received");
    expect(await Bun.file(value.paths.manifestPath).exists()).toBe(false);
    await value.retained();
  });
});

linux("a source registration using a runtime symlink still identifies its real listener", async () => {
  await fixture(async value => {
    const runtime = join(value.directory, "runtime alias");
    await symlink(process.execPath, runtime);
    await writeFile(value.paths.hostPath, makeHostLauncher(false, runtime, join(value.repo, "src/native-host.ts")));
    const child = await value.spawn();
    await unregisterLinuxHost(value.home);
    expect(await child.exited).toBe(0);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(false);
    await value.retained();
  });
});

linux("an API-unreachable verified listener that ignores TERM is killed and migrated", async () => {
  await fixture(async value => {
    const child = await value.spawn({ ignoreTerm: true });
    await value.discovery(child.pid);
    await unregisterLinuxHost(value.home);
    expect(child.signalCode).toBe("SIGKILL");
    expect(await readFile(join(value.directory, "term-received"), "utf8")).toBe("received");
    expect(await Bun.file(join(value.paths.stateDir, "daemon.json")).exists()).toBe(false);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(false);
    await value.retained();
  });
}, 10_000);

linux("an unrelated live listener is neither killed nor unlinked", async () => {
  await fixture(async value => {
    const child = await value.spawn({ unknown: true });
    await expect(unregisterLinuxHost(value.home)).rejects.toThrow("Cannot verify the process listening");
    expect(child.exitCode).toBeNull();
    expect((await lstat(value.paths.socketPath)).isSocket()).toBe(true);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(true);
    expect(await Bun.file(join(value.directory, "term-received")).exists()).toBe(false);
    await value.retained();
  });
});

linux("discovery naming a different live PID never authorizes a listener kill", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    const original = await value.discovery(process.pid);
    await expect(unregisterLinuxHost(value.home)).rejects.toThrow("Cannot verify/stop");
    expect(child.exitCode).toBeNull();
    expect(await readFile(join(value.paths.stateDir, "daemon.json"), "utf8")).toBe(original);
    expect(await Bun.file(join(value.directory, "term-received")).exists()).toBe(false);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(true);
  });
});

linux("changed discovery after TERM prevents escalation to KILL and unregister", async () => {
  await fixture(async value => {
    const child = await value.spawn({ ignoreTerm: true, changeDiscovery: true });
    await value.discovery(child.pid);
    await expect(unregisterLinuxHost(value.home)).rejects.toThrow("discovery/credential changed");
    expect(child.exitCode).toBeNull();
    expect(await readFile(join(value.paths.stateDir, "daemon.json"), "utf8")).toBe('{"changed":true}');
    expect(await Bun.file(value.paths.configPath).exists()).toBe(true);
    await value.retained();
  });
}, 10_000);

linux("a socket-path symlink is preserved without signalling its target listener", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    const target = join(value.paths.stateDir, "held.sock");
    const { rename } = await import("node:fs/promises");
    await rename(value.paths.socketPath, target);
    await symlink(target, value.paths.socketPath);
    await expect(unregisterLinuxHost(value.home)).rejects.toThrow("user-owned Unix socket");
    expect(child.exitCode).toBeNull();
    expect((await lstat(value.paths.socketPath)).isSymbolicLink()).toBe(true);
    expect(await Bun.file(value.paths.configPath).exists()).toBe(true);
  });
});

linux("socket replacement during cleanup is preserved instead of unlinked", async () => {
  await fixture(async value => {
    const child = await value.spawn();
    child.kill("SIGKILL");
    await child.exited;
    await expect(recoverLinuxEndpoint({ ...value.paths, beforeChange: async () => {
      await rm(value.paths.socketPath);
      await writeFile(value.paths.socketPath, "UNRELATED_SYNTHETIC_FILE");
    } })).rejects.toThrow("user-owned Unix socket");
    expect(await readFile(value.paths.socketPath, "utf8")).toBe("UNRELATED_SYNTHETIC_FILE");
    expect(await Bun.file(value.paths.configPath).exists()).toBe(true);
  });
});
