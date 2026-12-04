import { readdir, readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";

export async function generateNotices(destination: string) {
  await mkdir(destination, { recursive: true });
  await copyFile("third_party/BUN-LICENSE.md", join(destination, "BUN-LICENSE.md"));
  await copyFile("third_party/README.md", join(destination, "PROVENANCE.md"));
  const inventory: unknown[] = [];
  async function scan(modules: string) {
    let entries;
    try { entries = await readdir(modules, { withFileTypes: true }); } catch (error: any) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !entry.isDirectory()) continue;
      if (entry.name.startsWith("@")) { await scan(join(modules, entry.name)); continue; }
      const directory = join(modules, entry.name);
      let pkg;
      try { pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8")); } catch { continue; }
      const name = `${pkg.name}-${pkg.version}`.replace(/[^a-z0-9_.-]/gi, "_");
      const licenseFiles = (await readdir(directory, { withFileTypes: true })).filter(file => file.isFile() && /^(?:license|licence|notice|copying)(?:[.-].*)?$/i.test(file.name));
      if (licenseFiles.length) {
        await mkdir(join(destination, name), { recursive: true });
        for (const file of licenseFiles) await copyFile(join(directory, file.name), join(destination, name, file.name));
      }
      inventory.push({ name: pkg.name, version: pkg.version, license: pkg.license || null, repository: pkg.repository || null, files: licenseFiles.map(file => file.name) });
      await scan(join(directory, "node_modules"));
    }
  }
  await scan("node_modules");
  await writeFile(join(destination, "inventory.json"), JSON.stringify(inventory, null, 2) + "\n");
}
