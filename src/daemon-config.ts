import { mkdir, chmod, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { getBridgePaths } from "./platform.ts";
import { SCOPES, type Scope } from "./api-types.ts";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("hex");
export type Principal = { id: string; name: string; scopes: Scope[]; hash: string; admin?: boolean };
export type LocalConnection = { version: 1; url: string; token: string; pid: number };
export async function secureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(path, 0o700);
}
export async function writePrivate(path: string, value: unknown) {
  // Same-directory rename prevents a crash/partial write from truncating the
  // last valid credentials file. This is atomic replacement, not fsync durability.
  const temporary = `${path}.${randomBytes(16).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}
export async function loadOwner(stateDir = getBridgePaths().stateDir) {
  await secureDirectory(stateDir);
  const path = join(stateDir, "owner-token");
  let token: string;
  try { token = (await readFile(path, "utf8")).trim(); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    token = newToken();
    try { await writeFile(path, token + "\n", { flag: "wx", mode: 0o600 }); }
    catch (error: any) { if (error.code !== "EEXIST") throw error; token = (await readFile(path, "utf8")).trim(); }
  }
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid owner-token file; do not overwrite it automatically.");
  if (process.platform !== "win32") await chmod(path, 0o600);
  return token;
}
export async function readConnection(stateDir = getBridgePaths().stateDir): Promise<LocalConnection> {
  try {
    const value = JSON.parse(await readFile(join(stateDir, "daemon.json"), "utf8"));
    const url = new URL(value.url);
    if (value.version !== 1 || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error("Invalid discovery");
    return value;
  } catch { throw new Error("Cannot load valid local daemon discovery. Start the daemon and inspect configuration privately."); }
}
export function validScopes(value: unknown): value is Scope[] {
  return Array.isArray(value) && value.length > 0 && value.every(scope => SCOPES.includes(scope));
}
