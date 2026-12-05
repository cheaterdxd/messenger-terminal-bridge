import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareLinuxExtension } from "../../scripts/setup-linux.ts";

test("Chromium assigns the pre-registered ID to the installed public-key extension", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fbterm-extension-id-"));
  let context: BrowserContext | undefined;
  try {
    const source = join(directory, "synthetic-extension");
    await mkdir(source);
    // No nativeMessaging permission, Messenger matches, production files or login.
    await writeFile(join(source, "manifest.json"), JSON.stringify({
      manifest_version: 3, name: "Synthetic installer ID fixture", version: "1.0.0",
      background: { service_worker: "worker.js" },
    }));
    await writeFile(join(source, "worker.js"), "self.addEventListener('install', () => {});\n");
    const installed = await prepareLinuxExtension(source, join(directory, "home"));
    context = await chromium.launchPersistentContext(join(directory, "browser-profile"), {
      channel: "chromium", headless: true,
      args: [`--disable-extensions-except=${installed.extensionDirectory}`, `--load-extension=${installed.extensionDirectory}`],
    });
    await context.route("**/*", route => route.abort());
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker", { timeout: 15_000 });
    expect(new URL(worker.url()).hostname).toBe(installed.extensionId);
  } finally {
    await context?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
