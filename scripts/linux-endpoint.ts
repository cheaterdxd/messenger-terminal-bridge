import { lstat, readFile, readdir, readlink, realpath, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";

export type LinuxEndpointOptions = {
  socketPath: string;
  stateDir: string;
  source?: { runtime: string; directory: string };
  expectedPid?: number;
  beforeChange?: () => Promise<void>;
};

type ProcessIdentity = { pid: number; start: string; exe: string; command: string; cwd: string };
const missing = (error: any) => error.code === "ENOENT" || error.code === "ESRCH";
const pause = () => new Promise(resolve => setTimeout(resolve, 100));

async function endpoint(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isSocket() || stat.uid !== process.getuid?.()) {
      throw new Error(`Cannot recover native endpoint at ${path}: expected a user-owned Unix socket; nothing was removed.`);
    }
    return stat;
  } catch (error: any) { if (missing(error)) return undefined; throw error; }
}

async function listening(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.setTimeout(500);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => { socket.destroy(); reject(new Error("Native endpoint probe timed out; no process was signalled or endpoint removed.")); });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
      else reject(new Error("Cannot probe native endpoint; no process was signalled or endpoint removed."));
    });
  });
}

// Kernel socket inodes differ from the filesystem socket inode. Preserve the
// full path (including spaces) and require a stream listener before finding PIDs.
async function sockets(path: string) {
  const table = await readFile("/proc/net/unix", "utf8");
  return table.split("\n").flatMap(line => {
    const row = /^\S+\s+\S+\s+\S+\s+([\da-f]+)\s+([\da-f]+)\s+\S+\s+(\d+)\s+(.*)$/i.exec(line);
    return row?.[4] === path ? [{ inode: row[3], listener: row[2] === "0001" && (parseInt(row[1], 16) & 0x10000) !== 0 }] : [];
  });
}

async function processIdentity(pid: number): Promise<ProcessIdentity | undefined> {
  const directory = `/proc/${pid}`;
  try {
    if ((await lstat(directory)).uid !== process.getuid?.()) throw new Error("Native endpoint process is not owned by this user; nothing was signalled.");
    const stat = await readFile(join(directory, "stat"), "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" || fields[0] === "X") return undefined;
    if (!/^\d+$/.test(fields[19] || "")) throw new Error("Cannot verify native endpoint process start time; nothing was signalled.");
    const [exe, command, cwd] = await Promise.all([
      readlink(join(directory, "exe")), readFile(join(directory, "cmdline"), "utf8"), readlink(join(directory, "cwd")),
    ]);
    return { pid, start: fields[19], exe, command, cwd };
  } catch (error: any) { if (missing(error)) return undefined; throw error; }
}

export async function linuxProcessGone(pid: number) {
  if (process.platform !== "linux") return false;
  return await processIdentity(pid) === undefined;
}

async function recognized(identity: ProcessIdentity, options: LinuxEndpointOptions) {
  if (identity.pid <= 1 || identity.pid === process.pid) return false;
  const exe = identity.exe.replace(/ \(deleted\)$/, "");
  if (exe === join(options.stateDir, "bin/fbterm")) return true;
  if (!options.source) return false;
  const runtime = await realpath(options.source.runtime).catch(() => options.source!.runtime);
  if (exe !== options.source.runtime && exe !== runtime) return false;
  const args = identity.command.split("\0").filter(Boolean);
  const script = args[1] === "run" ? args[2] : args[1];
  if (!script) return false;
  return ["src/cli.ts", "src/daemon.ts", "src/terminal.ts", "examples/read-events.ts"]
    .some(entry => resolve(identity.cwd, script) === join(options.source!.directory, entry));
}

async function owner(inodes: Set<string>, options: LinuxEndpointOptions) {
  const matches: ProcessIdentity[] = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const directory = `/proc/${name}`;
    try {
      if ((await lstat(directory)).uid !== process.getuid?.()) continue;
      for (const fd of await readdir(join(directory, "fd"))) {
        let target: string;
        try { target = await readlink(join(directory, "fd", fd)); }
        catch (error: any) { if (missing(error)) continue; throw error; }
        const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
        if (!inode || !inodes.has(inode)) continue;
        const identity = await processIdentity(Number(name));
        if (identity) matches.push(identity);
        break;
      }
    } catch (error: any) {
      if (!missing(error) && error.code !== "EACCES" && error.code !== "EPERM") throw error;
    }
  }
  if (matches.length !== 1 || !await recognized(matches[0], options)
    || (options.expectedPid !== undefined && options.expectedPid !== matches[0].pid)) {
    throw new Error("Cannot verify the process listening on the native endpoint as this user's fbterm. No process was signalled; close that listener and retry.");
  }
  return matches[0];
}

// Only installation calls this, after a successful build. No fuser/pkill, old
// executable invocation, or PID guessing; /proc maps the exact listener to its
// same-user executable/source entrypoint. Never send native protocol commands.
export async function recoverLinuxEndpoint(options: LinuxEndpointOptions) {
  const original = await endpoint(options.socketPath);
  if (!original) return;
  if (process.platform !== "linux") throw new Error("Native endpoint recovery requires Linux; nothing was removed.");
  if (options.expectedPid !== undefined) {
    const expected = await processIdentity(options.expectedPid);
    if (expected && !await recognized(expected, options)) throw new Error("Cannot verify the discovered process as fbterm; nothing was signalled or removed.");
  }
  const unchanged = async () => {
    const current = await endpoint(options.socketPath);
    if (current && (current.dev !== original.dev || current.ino !== original.ino)) {
      throw new Error("Native endpoint changed during recovery; installation stopped before removing it.");
    }
    return current;
  };
  let stopped = false;
  if (await listening(options.socketPath)) {
    const rows = await sockets(options.socketPath);
    const inodes = new Set(rows.filter(row => row.listener).map(row => row.inode));
    if (!inodes.size) throw new Error("Native listener changed during verification; nothing was signalled.");
    const identity = await owner(inodes, options);
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (!await processIdentity(identity.pid)) break;
      await options.beforeChange?.();
      await unchanged();
      const current = await processIdentity(identity.pid);
      if (!current) break;
      if (JSON.stringify(current) !== JSON.stringify(identity)) throw new Error("Native listener process changed during recovery; no further signal was sent.");
      console.log(`Stopping verified fbterm native listener (pid ${identity.pid}, ${signal})...`);
      try { process.kill(identity.pid, signal); }
      catch (error: any) { if (!missing(error)) throw error; }
      for (let attempt = 0; attempt < 20 && !await linuxProcessGone(identity.pid); attempt++) await pause();
    }
    if (!await linuxProcessGone(identity.pid)) throw new Error("Verified fbterm listener has not exited; registration was not removed.");
    stopped = true;
  }
  // Linux can report process exit before the last kernel socket reference is
  // released. Give only our verified stopped listener a bounded settling period.
  // Refused connect alone is insufficient: a socket may be bound but not yet listening.
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!await unchanged()) return;
    if (!await listening(options.socketPath) && !(await sockets(options.socketPath)).length) break;
    if (!stopped || attempt === 19) throw new Error("Native endpoint is active or changing; it was not removed.");
    await pause();
  }
  await options.beforeChange?.();
  if (!await unchanged()) return;
  if ((await sockets(options.socketPath)).length) throw new Error("Native endpoint became active during cleanup; it was not removed.");
  await unlink(options.socketPath);
  console.log("Removed verified stale fbterm native socket. Credentials were retained.");
}
