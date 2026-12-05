# Messenger Terminal Bridge

[![CI](https://github.com/cheaterdxd/messenger-terminal-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/cheaterdxd/messenger-terminal-bridge/actions/workflows/ci.yml)

[Tiếng Việt](README.vi.md) · [Integration](docs/integration.md) · [HTTP API](docs/api.md) · [MCP](docs/mcp.md) · [Contributing](CONTRIBUTING.md)

Read rendered Messenger conversations and prepare/send replies through a local Chrome extension. An independent daemon owns observation and exposes a versioned, authenticated loopback API. The terminal, SDK and MCP adapter are clients of that API.

Experimental and unofficial; not affiliated with Meta. No cookie export or private Facebook messaging API is used. Only conversations/history actually rendered in Messenger are available. DOM observations do not verify server delivery or read status.

```mermaid
flowchart LR
  DOM[Messenger DOM] <--> Extension[Chrome extension]
  Extension <-->|Native Messaging| Host[Native host]
  Host <-->|OS-local JSONL| Daemon[Independent daemon + bounded cache]
  Daemon <-->|Bearer HTTP + SSE on 127.0.0.1| Terminal[Terminal chat]
  Daemon <--> SDK[Node/Bun SDK]
  Daemon <--> MCP[MCP stdio adapter]
```

## Documentation

| Goal | Guide |
| --- | --- |
| Install and chat | [Install](#install) / [Use](#use) |
| Connect an application | [Integration](docs/integration.md) / [Tiếng Việt](docs/integration.vi.md) |
| Implement an API client | [HTTP API v1](docs/api.md) / [SDK source](src/client.ts) |
| Connect an AI tool | [MCP setup and safety](docs/mcp.md) |
| Build/install standalone binaries | [Distribution](docs/distribution.md) |
| Understand internals | [Architecture](docs/architecture.md) / [Native wire protocol](docs/protocol.md) |
| Contribute or report vulnerabilities | [Contributing](CONTRIBUTING.md) / [Security](SECURITY.md) / [Community](CODE_OF_CONDUCT.md) |
| Diagnose loaded builds / run lifecycle checks | [Runtime health](docs/runtime-health.md) |
| Review remaining work | [Roadmap](docs/roadmap.md) / [Maintainer checklist](docs/maintainers.md) |

## Install

### Linux quick setup

After cloning or extracting this repository, run one command from its directory:

```sh
bash scripts/install-linux.sh
```

Requires **Linux x86_64 with glibc** and an existing native Google Chrome installation (not Flatpak/Snap). The script fetches the pinned Bun version if needed, checks its repository-pinned SHA-256, installs locked project dependencies, builds, installs per user, and starts the daemon. On Debian/Ubuntu, missing download tools can prompt for `sudo apt-get`; run the script itself as your desktop user, **without sudo**.

Then load the extension directory printed by the installer (normally `~/.local/share/fbterm/extension`) through Chrome Developer mode, open/reload Messenger, and run `~/.local/share/fbterm/bin/fbterm chat`. No extension ID needs to be copied: the installed extension receives a public key whose ID is registered in advance and retained on reinstall. Load the installed copy, not the repository's `extension/` directory. The runtime no longer needs the checkout or Bun after successful installation.

On every run, the installer checks existing fbterm files. After the new build succeeds, it authenticates and stops a verified existing daemon, then backs up and unregisters the verified old native host before installation, including a manual registration with a different extension ID. Credentials and an existing quick-install extension key/ID are retained. Stale Unix sockets are checked and removed automatically. If a legacy/hung listener remains, setup verifies the exact same-user fbterm process through Linux `/proc`, sends TERM and escalates to KILL only if it still does not exit. Disable/remove the old extension in Chrome when migrating; Chrome's extension list is not edited automatically. Unknown/corrupt registrations or unverifiable daemon discovery are preserved for inspection.

No PATH/profile changes or boot service are added; Chrome is not installed and no messages are sent. See [quick setup, upgrades and limits](docs/distribution.md#linux-one-command-setup).

### From source (Windows or Linux)

Requires Google Chrome and Bun; `.bun-version` pins the development/CI version.

```sh
git clone https://github.com/cheaterdxd/messenger-terminal-bridge.git
cd messenger-terminal-bridge
bun install --frozen-lockfile
```

1. Open `chrome://extensions`, enable Developer mode, Load unpacked → `extension/`.
2. Copy its ID and register the native host:
   ```sh
   bun run install-host -- <chrome-extension-id>
   ```
3. **Migration:** close any old terminal/read-only example that owned the socket before starting the daemon.
4. Start the independent background process, then chat:
   ```sh
   bun run daemon:start
   bun run start
   ```
5. Open/reload `https://www.facebook.com/messages/` or `https://www.messenger.com/`. Keep the tab open. Browser throttling can delay background updates.

`bun run daemon` runs in the foreground for diagnostics. `bun run daemon:stop` shuts it down. Quitting chat does **not** stop observation. The detached process is not an OS service and does not automatically restart at boot/crash.

The source host launcher uses this checkout and Bun's absolute path. Rerun installation if either moves. On Windows installation is HKCU (no admin) under `%LOCALAPPDATA%\fbterm`; Linux uses `~/.local/share/fbterm` and Chrome's native-host manifest directory.

### Standalone binaries

Build with `bun run build` (host OS) or `bun run build:all` (Windows/Linux x64). Outputs include the main binary, native-host binary, extension directory, MIT license, installation instructions, SDK and checksums under `dist/`.

The compiled binaries do not require Bun. Load the included extension, then run:

```text
fbterm install <chrome-extension-id>
fbterm daemon start
fbterm chat
```

Use `./fbterm` on Linux or `.\fbterm.exe` in PowerShell. See [distribution](docs/distribution.md) for verification, upgrade/uninstall and platform limits. Build outputs are local/CI artifacts; this does not imply a published release, npm package, browser-store listing or signed installer.

## Use

Inside chat:

| Command | Action |
| --- | --- |
| `list` | Show cached conversations from loaded sidebars. |
| `open <id>` | Select a loaded conversation in Messenger. |
| `send <text>` | Ask confirmation; create and approve one exact owner request. |
| `draft <text>` | Fill only; click Send yourself in the browser. |
| `notifications` / `notifications clear` | List / acknowledge local conversation alerts; does not mark Messenger read. |
| `bell on` / `bell off` | Enable / mute the terminal bell for this chat session. |
| `approvals` | List external tool send requests awaiting owner review. |
| `approve <id>` | Show exact recipient/text, ask confirmation, approve once. |
| `pick-send` | Select the Send control manually; selection click is intercepted. |
| `trace on` / `trace off` | Trace editor state/hashed IDs, not message contents. |
| `health` | Inspect loaded builds, page freshness and manual recovery advice. |
| `refresh` | Request a DOM scan on an unambiguous browser route. |
| `help` / `quit` | Help / close chat, leaving daemon running. |

The composer stays fixed at the bottom. PgUp/PgDn scroll messages; ↑/↓ navigate command history; Ctrl+C exits. New messages/trace output preserve partially typed input and its cursor. Use `bun run start -- --plain` for plain text and terminal scrollback.

The footer shows an `Alerts` conversation count and bell setting. Alerts collect loaded unread conversations and newly observed incoming messages/read-to-unread changes until `notifications clear`; they are not exact message counts or read receipts. Initial history, newly loaded unread sidebar rows and reconnect caches stay silent. Messages identified as your own do not alert.

Sound is off by default: run `bell on` or start with `fbterm chat --bell` (source: `bun run start -- --bell`). Bells are limited to one per three seconds, with no delayed backlog; plain/non-TTY output never emits a bell. Your terminal's bell configuration controls the actual sound/visual alert. Settings and acknowledgements last only for this chat session; no message data or notification settings are written to disk. Only loaded DOM observations are available, and the chat client must remain running.

The reader prioritizes semantic message envelopes (`aria-roledescription="tin nhắn"` / `"message"`) and parses sender/content from `aria-label`. Native/temporary IDs are reconciled with bounded, session-local logical IDs. Equal text alone never proves duplication.

### Sending and approval

External tools with `send` capability can only **request** a send. The daemon queues the immutable recipient/text for up to two minutes. Only the local owner credential can approve it. The terminal shows the exact request and asks `y`; MCP exposes no approval tool. Approval is single-use and commands are routed to one browser tab, never broadcast for sending. Ambiguous routes fail before dispatch.

The owner token is powerful: a program intentionally given that token can approve requests without the terminal. Human confirmation is supplied by the trusted owner UI, not cryptographically proven by HTTP. Do not give agents/tools the owner discovery file; create scoped credentials instead.

Results:

- `confirmed`: a new matching outgoing DOM message appeared; not verified delivery/read status.
- `observed`: matching new text appeared and the composer cleared, but sender direction was unknown.
- `unknown`: dispatched/click result could not be verified. Sending may have succeeded.
- `failed`: adapter reported an error; a draft may remain. Inspect before retrying.

No automatic insertion/click/send retries. Requests and results are in memory; after daemon restart a missing request does not prove it was never sent.

### Manual Send-button selection

Automatic detection recognizes `Nhấn Enter để gửi` / `Press Enter to send`, standard Send labels and SVG titles. If needed, type a temporary draft so Send is visible, run `pick-send`, and click the actual button. That selection click does not send. Esc cancels; selection expires after 60 seconds. Clear the temporary draft before sending another text.

The selection is page-local and rematches unique SVG geometry or labels after ordinary re-renders. Reloading the page or changing icon/structure may require selecting again. Existing different drafts are preserved; a matching draft is reused rather than inserted twice.

## Integrating another tool

Create a least-privilege token (the credential file is a secret):

```sh
bun run cli token create --name my-reader --scopes read --output my-reader.credentials.json
```

Import `BridgeClient` from this checkout in Bun, or build and import `dist/sdk/client.js` in Node. The SDK has typed requests, draft/send-request helpers and an async SSE iterator. No API method retries sends or approves external requests automatically. Multiple tools can subscribe while the terminal is open or closed.

```ts
import { BridgeClient } from "./src/client.ts";
const bridge = await BridgeClient.fromCredentialsFile("my-reader.credentials.json");
console.log(await bridge.threads());
for await (const event of bridge.events()) {
  // Private, untrusted data. Upsert messages by (threadId, id).
}
```

For an AI client, see [MCP configuration](docs/mcp.md). MCP is stdio, read-only by default, and uses a scoped token rather than automatically loading the owner token.

## Troubleshooting

- **Which layer is stale?** Run `health` in chat or `bun run cli doctor` (`fbterm doctor`). Build identity, connection and page/editor observations are separate; warnings never retry sends or reload tabs. See [runtime health](docs/runtime-health.md).
- **Daemon unavailable:** run `bun run daemon` in the foreground; check socket ownership and port conflicts. Do not delete a live process's endpoint.
- **No browser connection/data:** register the exact extension ID, start daemon, then reload Messenger. Check extension service-worker errors.
- **Ambiguous route:** keep the desired conversation in one connected Messenger tab/profile. The daemon intentionally refuses ambiguous sends.
- **No other conversations/history:** only rendered content is available. Open the conversation or load older messages in Messenger.
- **Editor/send failure:** use `draft <text>` and review manually; do not retry an uncertain send blindly.
- **After upgrading daemon code:** quit chat, run `bun run daemon:stop`, then `bun run daemon:start` and reopen chat. Reload the extension/Messenger for content-script changes. Reopening chat alone does not replace a running daemon.
- **Trace:** `trace on`, reproduce once, `trace off`. Trace records editor state/lengths/hashed IDs; surrounding transcript and API events still contain private messages.
- **Token revoked/stale daemon URL:** create/load the correct scoped credential. Tokens persist locally, but requests/cache/replay do not persist across daemon restarts.

## Uninstall

1. Stop daemon and remove the extension from Chrome.
2. Run `fbterm uninstall-host --yes` (source: `bun run cli uninstall-host --yes`). This removes the registration/config/launcher, not tokens or installed binaries.
3. After all bridge processes exit, remove the fbterm state directory if you want to erase credentials/binaries. Windows uses `%LOCALAPPDATA%\fbterm`; Linux uses `~/.local/share/fbterm`.

For manual Windows registration removal: `reg.exe delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.local.fbterm" /f`. Linux manifest: `~/.config/google-chrome/NativeMessagingHosts/com.local.fbterm.json`.

## Development checks

```sh
bun install --frozen-lockfile
bun run check  # strict typecheck + unit/integration/docs tests
bun x playwright install --with-deps chromium
bun run test:browser
bun run build
bun scripts/smoke-build.ts
```

Tests use isolated synthetic data, not account credentials or real messages. They cover DOM/editor behavior, native frames, daemon auth/scopes/routing/approvals, SDK subscribers, MCP stdio, terminal lifecycle and docs. The Chromium gate runs a local synthetic page with simulated worker/native transport, not real Messenger; `bun run test:soak -- --seconds 1800` explicitly requests a longer fixture run. See [scope and report details](docs/runtime-health.md#browser-reliability-gate). CI builds/smokes the host platform on Windows/Linux; verify hosted results separately from local results.

Engineering baseline and remaining release blockers: [review / quality gates](docs/reviews/engineering-review.md).

## License and repository settings

[MIT License](LICENSE) — Copyright (c) 2026 cheaterdxd. Preserve required notices; third-party dependencies retain their own licenses. The project/SDK build remain private to prevent accidental npm publication.

Private vulnerability reporting and main-branch protection have been configured via GitHub API. Main requires PRs, strict Windows/Linux CI and resolved discussions, blocks force-push/deletion and applies to admins. Peer approval count is zero for the solo maintainer. Workflow changes must be pushed on a feature branch/PR before the new checks can run. The admin-only `bun run configure-github` script can verify/apply initial settings without printing credentials; it preserves pre-existing protection rules rather than overwriting them.
