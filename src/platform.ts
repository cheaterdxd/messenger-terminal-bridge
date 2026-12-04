import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { HOST_NAME } from "./shared.ts";

export const WINDOWS_REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

export function getBridgePaths(
  platform: string = process.platform,
  home: string = homedir(),
  localAppData: string | undefined = process.env.LOCALAPPDATA,
) {
  if (platform !== "win32" && platform !== "linux") {
    throw new Error(`Unsupported platform: ${platform}. Use Windows or Linux.`);
  }
  const isWindows = platform === "win32";
  const path = isWindows ? win32 : posix;
  const stateDir = isWindows
    ? path.join(localAppData || path.join(home, "AppData", "Local"), "fbterm")
    : path.join(home, ".local", "share", "fbterm");
  // Windows named pipes live in a separate namespace, not in the filesystem.
  // Scope the name to this user's installation so users don't share a bridge.
  const pipeId = createHash("sha256").update(stateDir.toLowerCase()).digest("hex").slice(0, 24);
  return {
    isWindows,
    stateDir,
    configPath: path.join(stateDir, "config.json"),
    hostPath: path.join(stateDir, isWindows ? "native-host.cmd" : "native-host"),
    manifestPath: isWindows
      ? path.join(stateDir, `${HOST_NAME}.json`)
      : path.join(home, ".config", "google-chrome", "NativeMessagingHosts", `${HOST_NAME}.json`),
    socketPath: isWindows ? `\\\\.\\pipe\\fbterm-${pipeId}` : path.join(stateDir, "bridge.sock"),
  };
}

export function makeHostLauncher(isWindows: boolean, bun: string, script: string): string {
  if (isWindows) {
    // Percent expansion still happens inside cmd.exe quotes; delayed expansion
    // must be disabled to preserve exclamation marks in installation paths.
    const quote = (value: string) => {
      if (/[\r\n"]/u.test(value)) throw new Error("Invalid native host launcher path");
      return `"${value.replaceAll("%", "%%")}"`;
    };
    return `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${quote(bun)} ${quote(script)} %*\r\nexit /b %errorlevel%\r\n`;
  }
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nexec ${quote(bun)} ${quote(script)} "$@"\n`;
}
