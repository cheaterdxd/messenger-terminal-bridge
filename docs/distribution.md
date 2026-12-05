# Build, install and remove standalone distributions

[Home](../README.md) · [Integration](integration.md) · [Maintainers](maintainers.md)

## Linux one-command setup

From a cloned or extracted checkout:

```sh
bash scripts/install-linux.sh
```

Run as your desktop user, not root. Supported scope: Linux x86_64/glibc and native Google Chrome, already installed at its standard native-messaging configuration location. Chromium, Chrome Flatpak/Snap, ARM, musl/Alpine and other browser packages are not covered by this setup path. A network connection is required for the toolchain, locked packages and build dependencies; no Facebook login is needed during installation.

The script:

1. Checks platform and prerequisites. If `curl`, `unzip` or `sha256sum` is missing, Debian/Ubuntu can install `curl unzip ca-certificates coreutils` through `sudo apt-get`. Other distributions need those tools installed with their own package manager. `--no-system-deps` disables automatic apt installation.
2. Uses an existing matching Bun or downloads the exact `.bun-version` Linux x64 baseline archive from the official Bun release. The download must match `scripts/toolchains/bun-linux-x64-baseline-VERSION.sha256`, reviewed against that release's `SHASUMS256.txt`. Cached tooling is kept under `${XDG_CACHE_HOME:-$HOME/.cache}/fbterm/toolchains/`. The pinned hash detects download substitution relative to this checkout; it is not release signing.
3. Inspects existing installation files without changing them. Recognized fbterm registrations with an older/different extension ID are accepted for migration. Checks include user-owned regular files/directories, configuration shape, native-host name, stdio transport, expected per-user launcher/binary path and a single matching extension origin. Malformed/unrecognized files and symlinks are preserved instead of overwritten; old binaries or launchers are never executed to discover/uninstall them.
4. Runs locked dependency installation and the normal host build, including strict typechecking. It does not install test Chromium or run the browser test suite on an end user's machine. As with a manual build, generated `dist/` is replaced. A failed build leaves the old daemon and registration alone.
5. Under the per-user install lock, verifies any discovered daemon using the saved owner credential and an authenticated owner-status response, requests normal shutdown, and waits for discovery/native-endpoint cleanup. If the API is unavailable, shutdown stalls, or a legacy listener has no discovery, Linux recovery checks the exact socket and its kernel listener. An inactive, user-owned Unix socket is removed only after refused connection, no remaining kernel entry and unchanged filesystem identity. A live listener is stopped only after `/proc` verifies the same-user executable/source entrypoint, listener file descriptor and process start time; TERM is followed by KILL after two seconds if needed, with identity/discovery rechecks before signalling. A matching dead discovery record is then removed. No PID guessing, broad `pkill`/`fuser`, old executable invocation or additional system package is needed. Unrelated listeners, non-socket files, symlinks, rejected authentication, malformed API responses and changing state remain protected. Setup then backs up and removes only the verified old fbterm config, native-host manifest and source launcher. Owner/scoped credentials, binaries and the installed extension key are not deleted.
6. Stages a permanent extension copy under `~/.local/share/fbterm/extension`. A generated RSA public key is added only to this copy's manifest; the private key is discarded. Chrome derives the ID from this public key, so the script can register the exact origin before the extension is loaded. The public key is retained on reinstall; no signing or browser-store publication is implied. The source extension is unchanged.
7. Invokes the compiled install command to copy both executables into `~/.local/share/fbterm/bin/` and register Chrome's per-user native host, then starts the independent daemon. `--no-start` still stops a verified old daemon but skips starting the replacement. No shell profile/PATH changes, browser automation, login, messages, boot service or automatic runtime restarts are added.

After success, load **the printed installed extension path**, not the checkout's `extension/`, through `chrome://extensions` → Developer mode → Load unpacked. The directory is hidden; paste its absolute printed path into the file chooser if needed. Open/reload Messenger, then run:

```sh
~/.local/share/fbterm/bin/fbterm chat
```

For later sessions, if the daemon has stopped:

```sh
~/.local/share/fbterm/bin/fbterm daemon start
~/.local/share/fbterm/bin/fbterm chat
```

No extension-ID prompt is required, and the installed runtime does not depend on the checkout or Bun. The daemon is intentionally not started on boot. Diagnostics: `~/.local/share/fbterm/bin/fbterm doctor`.

### Reinstall or migrate

For an existing quick installation: disable the extension, close chat/MCP clients and rerun the same script. It verifies/stops an existing daemon and unregisters the old host itself; no manual `daemon stop` or `uninstall-host --yes` is required for a recognized, healthy installation. It preserves the installed extension key/ID and owner/scoped credentials. Reload the extension and Messenger afterwards. Review any pending/uncertain sends before an intentional reinstall; shutdown does not replay them.

For an older manual/source registration, disable/remove the old extension in Chrome, close clients and run the same quick setup command. A verified old registration is removed even if its extension ID differs. Load the new permanent installed extension afterwards. The script does not edit Chrome's extension list or change the repository extension's ID. Recognized same-user legacy terminals/readers can be stopped automatically even without daemon discovery, using the registered source runtime/entrypoint. Unrecognized listeners still need manual closure. Linux `/proc` must permit same-user process/socket inspection; recovery stops if it cannot establish ownership.

A per-user lock blocks overlapping final installation; after an interrupted install, inspect a remaining `~/.local/share/fbterm/.install-lock` before removing it. Installation failures can leave partial changes; errors are reported, and the daemon is not deliberately started after a failed host-install command. Previous registration files are retained under `.registration-previous-*` and previous extension files under `.extension-previous-*` when applicable; successful installation removes these temporary backups. Credentials are never part of unregister cleanup. This is not a transactional upgrade or automatic rollback system. Corrupt/unrecognized state, mismatched credentials, an unrelated/unverifiable listener or changing discovery require inspection rather than forced cleanup. A leftover `bridge.sock` after a crash no longer blocks setup solely because the path exists; verified stale sockets and verified stopped-daemon discovery are recovered automatically.

Local validation exercised fresh bootstrap, checksum verification, Linux compilation, per-user host registration, installed daemon startup and compiled native-host identity handshake on Ubuntu 24.04 under WSL, using an isolated temporary HOME containing spaces, an apostrophe and a literal dollar sign. The migration check then reinstalled over a running compiled daemon with `--no-start`, migrated a real source launcher/daemon with a different manual extension ID, and reinstalled/restarted the running compiled installation. The complete installer also recovered real compiled-daemon crashes both with and without discovery, and stopped a verified compiled listener when its saved API origin was unreachable. It verified quick-install key retention, unchanged owner/scoped credential files, continued scoped-SDK access and removal of successful temporary backups. Installer regressions on Linux cover real SIGKILL-leftover sockets, dead discovery, recognized legacy listener shutdown, TERM-to-KILL escalation, unrelated listeners, runtime symlinks, changed discovery during escalation, socket symlinks and path replacement. The original installer regressions, including registration-symlink refusal, remain covered. The generated ID was separately verified by loading a synthetic public-key extension in headless Chromium. Native Google Chrome with a real Messenger account and the missing-package/sudo apt path were not exercised by these checks.

The manifest `key` mechanism is documented in [Chrome's manifest reference](https://developer.chrome.com/docs/extensions/reference/manifest/key); ID derivation follows [Chromium's implementation](https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/id_util.cc). Download checksums are recorded from the [pinned Bun release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5).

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
