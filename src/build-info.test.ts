import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { calculateBuildInfo, generateBuildInfo } from "../scripts/build-info.ts";

test("build identity is deterministic across line endings and excludes generated outputs", async () => {
  const root = await mkdtemp(join(tmpdir(), "fbterm-build-identity-"));
  try {
    await mkdir(join(root, "src")); await mkdir(join(root, "extension"));
    await writeFile(join(root, "package.json"), '{"version":"0.2.0"}\n');
    await writeFile(join(root, "bun.lock"), '{}\n');
    const source = join(root, "src/sample.ts");
    await writeFile(source, "const value = 1;\r\n");
    const first = await generateBuildInfo(root);
    await writeFile(source, "const value = 1;\n");
    expect(await calculateBuildInfo(root)).toEqual(first);
    expect(await generateBuildInfo(root)).toEqual(first);
    expect(JSON.parse(await readFile(join(root, "generated/runtime-build.json"), "utf8"))).toEqual(first);
    await writeFile(join(root, "extension/build-info.js"), "old generated output");
    expect(await calculateBuildInfo(root)).toEqual(first);
    await writeFile(source, "const value = 2;\n");
    expect((await calculateBuildInfo(root)).buildId).not.toBe(first.buildId);
  } finally { await rm(root, { recursive: true, force: true }); }
});
