import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBridgePaths, makeHostLauncher, WINDOWS_REGISTRY_KEY } from "./platform.ts";

describe("platform paths", () => {
  test("preserves Linux installation locations", () => {
    const paths = getBridgePaths("linux", "/home/alex", undefined);
    expect(paths.isWindows).toBe(false);
    expect(paths.stateDir).toBe("/home/alex/.local/share/fbterm");
    expect(paths.configPath).toBe("/home/alex/.local/share/fbterm/config.json");
    expect(paths.hostPath).toBe("/home/alex/.local/share/fbterm/native-host");
    expect(paths.manifestPath).toBe("/home/alex/.config/google-chrome/NativeMessagingHosts/com.local.fbterm.json");
    expect(paths.socketPath).toBe("/home/alex/.local/share/fbterm/bridge.sock");
  });

  test("uses Windows local app data and a named pipe", () => {
    const paths = getBridgePaths("win32", "C:\\Users\\Alex", "D:\\Local AppData");
    expect(paths.isWindows).toBe(true);
    expect(paths.stateDir).toBe("D:\\Local AppData\\fbterm");
    expect(paths.configPath).toBe("D:\\Local AppData\\fbterm\\config.json");
    expect(paths.hostPath).toBe("D:\\Local AppData\\fbterm\\native-host.cmd");
    expect(paths.manifestPath).toBe("D:\\Local AppData\\fbterm\\com.local.fbterm.json");
    expect(paths.socketPath).toMatch(/^\\\\\.\\pipe\\fbterm-[a-f0-9]{24}$/);
    expect(WINDOWS_REGISTRY_KEY).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.local.fbterm");
  });

  test("falls back to the Windows home directory", () => {
    expect(getBridgePaths("win32", "C:\\Users\\Alex", "").stateDir)
      .toBe("C:\\Users\\Alex\\AppData\\Local\\fbterm");
  });

  test("pipe names are stable, case insensitive, and scoped per installation", () => {
    const first = getBridgePaths("win32", "C:\\Users\\Alex", "C:\\Local");
    expect(first.socketPath).toBe(getBridgePaths("win32", "C:\\Users\\Alex", "c:\\local").socketPath);
    expect(first.socketPath).not.toBe(getBridgePaths("win32", "C:\\Users\\Other", "C:\\Other").socketPath);
  });

  test("does not silently install unsupported platforms", () => {
    expect(() => getBridgePaths("darwin", "/Users/alex", "")).toThrow("Unsupported platform");
  });
});

describe("native host launchers", () => {
  test("quotes Linux executable and script paths", () => {
    expect(makeHostLauncher(false, "/home/alex's/bin/bun", "/code/my project/src/native-host.ts"))
      .toBe("#!/bin/sh\nexec '/home/alex'\\''s/bin/bun' '/code/my project/src/native-host.ts' \"$@\"\n");
  });

  test("quotes Windows paths and preserves forwarded Chrome arguments", () => {
    expect(makeHostLauncher(true, "C:\\Bun Folder\\bun.exe", "D:\\Code!\\100%\\native-host.ts"))
      .toBe('@echo off\r\nsetlocal DisableDelayedExpansion\r\n"C:\\Bun Folder\\bun.exe" "D:\\Code!\\100%%\\native-host.ts" %*\r\nexit /b %errorlevel%\r\n');
  });

  test.skipIf(process.platform !== "win32")("executes a Windows launcher with spaces, percent signs, and Unicode paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fbterm test "));
    try {
      const scriptDir = join(dir, "Tiếng Việt! 100%");
      await mkdir(scriptDir);
      const script = join(scriptDir, "echo-args.ts");
      const launcher = join(dir, "native-host.cmd");
      await writeFile(script, "console.log(JSON.stringify(process.argv.slice(2)));\n");
      await writeFile(launcher, makeHostLauncher(true, process.execPath, script));
      const origin = `chrome-extension://${"a".repeat(32)}/`;
      const child = Bun.spawnSync([
        "cmd.exe", "/d", "/s", "/c", `""${launcher}" "${origin}" "--parent-window=0""`,
      ], { windowsVerbatimArguments: true });
      expect(child.stderr.toString()).toBe("");
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(child.stdout.toString())).toEqual([origin, "--parent-window=0"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects paths that can break Windows command quoting", () => {
    expect(() => makeHostLauncher(true, 'C:\\bad"path', "script.ts")).toThrow();
    expect(() => makeHostLauncher(true, "bun.exe", "script\ninjected.ts")).toThrow();
  });
});
