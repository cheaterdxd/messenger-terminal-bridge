import { mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import { generateNotices } from "./notices.ts";
import { generateBuildInfo } from "./build-info.ts";
import { join } from "node:path";
import { createHash } from "node:crypto";

const pinned = (await readFile(".bun-version", "utf8")).trim();
if (Bun.version !== pinned) throw new Error(`Build with pinned Bun ${pinned}; runtime license provenance and target version must match.`);
const buildInfo = await generateBuildInfo();
const typecheck = Bun.spawnSync([process.execPath, "node_modules/typescript/bin/tsc", "--noEmit"], { stdout: "inherit", stderr: "inherit" });
if (typecheck.exitCode !== 0) throw new Error("Strict typecheck failed; existing dist outputs have not been removed.");
await rm("dist", { recursive: true, force: true });
const all = process.argv.includes("--all");
if (!all && !["win32", "linux"].includes(process.platform)) throw new Error("Host distribution is supported on Windows/Linux only; use --all for explicit cross-compilation.");
const targets = all ? ["windows", "linux"] : [process.platform === "win32" ? "windows" : "linux"];
const checksums: string[] = [];
for (const os of targets) {
  const suffix = os === "windows" ? ".exe" : "";
  const directory = join("dist", `fbterm-${os}-x64`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "BUILD.json"), JSON.stringify(buildInfo, null, 2) + "\n");
  for (const [entry, name] of [["src/cli.ts", "fbterm"], ["src/native-host.ts", "fbterm-native-host"]]) {
    const outfile = join(directory, name + suffix);
    const result = Bun.spawnSync([process.execPath, "build", "--compile", `--target=bun-${os}-x64-baseline`, "--define", "globalThis.__FBTERM_COMPILED__=true", entry, "--outfile", outfile], { stdout: "inherit", stderr: "inherit" });
    if (result.exitCode !== 0) throw new Error(`Binary compilation failed: ${os}/${name}`);
    checksums.push(`${createHash("sha256").update(await readFile(outfile)).digest("hex")}  ${outfile.replaceAll("\\", "/").replace(/^dist\//, "")}`);
  }
  await cp("extension", join(directory, "extension"), { recursive: true });
  await cp("LICENSE", join(directory, "LICENSE"));
  await writeFile(join(directory, "INSTALL.txt"), `FBTerm 0.2.0 — MIT, Copyright (c) 2026 cheaterdxd\n\n1. Load the included extension/ directory in Chrome Developer mode. Copy its ID.\n2. Run ./fbterm${suffix} install <extension-id> (PowerShell: .\\fbterm.exe).\n3. Run ./fbterm${suffix} daemon start, then ./fbterm${suffix} chat. Reload Messenger.\n4. Quit chat without stopping observation; daemon stop shuts down the service.\n\nThe installer copies binaries into your private fbterm state/bin directory and registers the native host for your OS account. Keep the unpacked extension directory in place or load it from a permanent location. No Bun is required for these binaries.\n\nUnregister: daemon stop; remove extension in Chrome; uninstall-host --yes. Tokens and installed binaries are kept until you remove the fbterm state directory after all processes exit.\n\nDocumentation/security: https://github.com/cheaterdxd/messenger-terminal-bridge\n`);
}
await mkdir("dist/sdk", { recursive: true });
await writeFile("dist/sdk/BUILD.json", JSON.stringify(buildInfo, null, 2) + "\n");
const sdk = await Bun.build({ entrypoints: ["src/client.ts"], outdir: "dist/sdk", target: "node", naming: "client.js" });
if (!sdk.success) throw new Error("SDK build failed");
const declarations = Bun.spawnSync([process.execPath, "node_modules/typescript/bin/tsc", "--ignoreConfig", "--declaration", "--emitDeclarationOnly", "--strict", "--skipLibCheck", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "--allowImportingTsExtensions", "--types", "bun", "--rootDir", "src", "--outDir", "dist/sdk/types", "src/client.ts"], { stdout: "inherit", stderr: "inherit" });
if (declarations.exitCode !== 0) throw new Error("SDK declaration emission failed");
await writeFile("dist/sdk/package.json", JSON.stringify({ name: "@fbterm/client", version: "0.2.0", private: true, type: "module", license: "MIT", engines: { node: ">=20" }, main: "./client.js", types: "./types/client.d.ts", exports: { ".": { types: "./types/client.d.ts", import: "./client.js" } } }, null, 2) + "\n");
await cp("LICENSE", "dist/sdk/LICENSE");
await generateNotices("dist/sdk/THIRD_PARTY_NOTICES");
for (const os of targets) await cp("dist/sdk/THIRD_PARTY_NOTICES", join("dist", `fbterm-${os}-x64`, "THIRD_PARTY_NOTICES"), { recursive: true });
await writeFile("dist/SHA256SUMS", checksums.join("\n") + "\n");
console.log("Built standalone binaries, unpacked extension, and source-compatible Node/Bun SDK. No artifact has been published.");
