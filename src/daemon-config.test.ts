import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writePrivate } from "./daemon-config.ts";

test("private JSON replaces atomically, restricts Unix modes and cleans failed staging files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fbterm-config-test-"));
  const path = join(dir, "clients.json");
  try {
    await writePrivate(path, { generation: 1 });
    await writePrivate(path, { generation: 2 });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ generation: 2 });
    expect(await readdir(dir)).toEqual(["clients.json"]);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    const blocked = join(dir, "blocked");
    await mkdir(blocked);
    await expect(writePrivate(blocked, {})).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual(["blocked", "clients.json"]);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ generation: 2 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
