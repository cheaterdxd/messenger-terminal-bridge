import { generateBuildInfo } from "./build-info.ts";
await generateBuildInfo();
const args = process.argv.slice(2).filter(value => value !== "--");
const soak = args.includes("--soak");
const index = args.indexOf("--seconds");
const seconds = index >= 0 ? Number(args[index + 1]) : soak ? 60 : 0;
if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error("Soak seconds must be an integer from 0 to 3600");
const child = Bun.spawn(["node", "node_modules/@playwright/test/cli.js", "test"], {
  env: { ...process.env, FBTERM_BUN_PATH: process.execPath, FBTERM_SOAK_SECONDS: String(seconds) }, stdout: "inherit", stderr: "inherit", stdin: "inherit",
});
process.exitCode = await child.exited;
