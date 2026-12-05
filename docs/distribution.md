# Build, install and remove standalone distributions

[Home](../README.md) · [Integration](integration.md) · [Maintainers](maintainers.md)

## Build

Development/builds require the exact Bun version in `.bun-version` and locked dependencies (the build verifies the runtime version so license provenance stays in sync):

```sh
bun install --frozen-lockfile
bun run build       # current Windows/Linux x64 platform
bun run build:all   # cross-compile Windows and Linux x64
bun scripts/smoke-build.ts
```

Outputs:

```text
dist/
  fbterm-windows-x64/       # if selected
    fbterm.exe
    fbterm-native-host.exe
    BUILD.json
    extension/
    LICENSE
    INSTALL.txt
    THIRD_PARTY_NOTICES/
  fbterm-linux-x64/         # if selected
    fbterm
    fbterm-native-host
    BUILD.json
    extension/
    LICENSE
    INSTALL.txt
    THIRD_PARTY_NOTICES/
  sdk/
    client.js
    BUILD.json
    types/*.d.ts
    package.json
    LICENSE
    THIRD_PARTY_NOTICES/
  SHA256SUMS
```

The build clears its generated `dist/` directory first. It includes installed dependency LICENSE/NOTICE/COPYING files and a metadata inventory (deliberately overinclusive), plus upstream Bun runtime licensing/relink instructions with pinned provenance. Redistribution obligations still need review; these notices are not a legal certification.

The build uses Bun's x64 baseline targets. Linux target uses the standard Bun Linux runtime (not a promise of compatibility with every libc/distro). ARM/macOS builds and signed MSI/deb/rpm installers are not included. The executable's `install` subcommand is the per-user native-host installer. These artifacts do not require Bun to run; the SDK needs Node 20+ or Bun.

Checksums cover the compiled binaries. From `dist/`, Linux can run `sha256sum -c SHA256SUMS`; Windows can compare `Get-FileHash -Algorithm SHA256` against the listed entry. A checksum from the same untrusted download is not a signature. No signing key or verified remote release is claimed.

`BUILD.json` records the deterministic version/build/protocol identity embedded in the binaries and shipped extension. Compare with `fbterm doctor`; a hash is not a signature. Source/build regeneration does not update a process or script already running. See [runtime health](runtime-health.md).

The smoke script runs the host binaries with isolated synthetic state: foreground/detached daemon startup, compiled native framing, compiled chat opening/closing, Node SDK access, compiled MCP stdio and shutdown. Cross-compilation alone is not execution validation; CI runs a host build/smoke on both OSes.

## Install binaries

1. Keep the distribution's `extension/` in a permanent location. Load it unpacked in Chrome Developer mode and copy its exact ID.
2. Linux: `chmod +x fbterm fbterm-native-host` if archive extraction lost executable modes.
3. Run `./fbterm install <extension-id>` (Windows PowerShell: `.\fbterm.exe install <extension-id>`).
4. The installer copies both binaries into the private fbterm state directory's `bin/`, writes a native-host manifest pointing directly to the native binary, and registers it in Chrome/HKCU. It does not add PATH entries or require admin.
5. Use the installed binary path, or add that `bin/` to PATH yourself:
   ```text
   fbterm daemon start
   fbterm chat
   ```
6. Reload Messenger. Stop the previous source terminal/reader first if it owned the native endpoint.

Windows state: `%LOCALAPPDATA%\fbterm`. Linux state: `~/.local/share/fbterm`. Owner/scoped credentials remain in that profile directory. Protect it; Windows does not gain a custom ACL merely from having a hashed pipe name.

The detached daemon survives terminal exit, but is not installed as a Windows Service/systemd unit and does not auto-start on boot or recover automatically after a crash. Run `daemon run` under your own service manager if you choose; document/review its account and file permissions.

## Upgrade

Temporarily disable the extension in Chrome to stop native reconnect attempts, then stop daemon and all bridge processes, including MCP clients. On Windows, running installed executables can prevent replacement. Build/download the new distribution, verify it, and rerun installation with the same extension ID. Existing owner/scoped credentials are retained. Reload the extension and Messenger after content-script changes. IDs can change when moving unpacked extensions; inspect/re-register intentionally rather than overwriting another extension registration.

## Remove

1. `fbterm daemon stop`; close chat/MCP and remove the extension in Chrome.
2. `fbterm uninstall-host --yes` unregisters the host and removes its manifest/config/source launcher. It intentionally does not erase credentials or delete its own running executable.
3. After every bridge process exits, manually remove the state directory to erase tokens and installed binaries. Remove the downloaded extension/distribution directory separately if no longer needed.

No message history database is created by the daemon; cache/approvals/results are in RAM. Terminal logs, redirected event files, consumers and OS/browser state can still retain messages independently.

## Publishing

The workflow builds CI artifacts; it does not automatically publish an npm package, browser-store extension or GitHub release. Release signing, artifact review and publication are maintainer decisions. The SDK's package metadata remains `private: true` to avoid accidental publication. MIT and dependency notices must accompany redistributed code/binaries.
