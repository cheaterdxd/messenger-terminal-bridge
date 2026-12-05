# Runtime health and lifecycle checks

[Home](../README.md) · [API](api.md) · [Distribution](distribution.md)

## Inspect before recovering

- In chat: `health` prints expected and observed builds plus recovery guidance. The quiet strip above messages shows health without adding transcript entries; it does not replace an active confirmation or draft.
- Source CLI: `bun run cli doctor`. Binary: `fbterm doctor`. Output is JSON and includes manifest presence, API reachability, loaded build identities and a suggested action. It does not execute that action.
- SDK: `await bridge.health()`; HTTP: authenticated `GET /v1/health`, `read` scope.

Health deliberately separates:

1. Daemon/API reachability and its loaded build.
2. Native connections and native-host identities (`source` or `binary` when reported).
3. Extension worker identity.
4. Content-script identity and last observed page/editor properties.

A connected socket does not prove Messenger is loaded. An observed writable editor does not guarantee a send will succeed. Diagnostics for a selected conversation do not substitute another conversation's editor; multiple observed matching pages produce an ambiguity warning. Hidden is not an error: background tabs can be usable. More than 60 seconds without a page observation produces a stale warning, not an assertion that the browser disconnected. Observation time is stamped by the daemon; the normal content heartbeat is 15 seconds, which Chrome may delay/freeze.

Unknown legacy metadata stays unknown. A different build hash is a diagnostic warning, **not** incompatibility. Explicitly different internal protocol versions reject mutating dispatch with HTTP 409 before dispatch; unknown legacy versions retain the existing checks. This is not negotiated support for future protocols. Nothing retries a send, reloads a tab, activates a window or restarts a process automatically.

## Which component needs attention?

| Observation | Suggested manual action |
| --- | --- |
| Daemon unavailable | Start it; inspect port/endpoint conflicts without deleting a live endpoint. |
| Daemon build differs | Review pending/uncertain sends, quit chat, stop/start daemon, reopen chat. |
| Native build unknown/differs | Restart extension/native host; for installed binaries, stop processes and reinstall the intended distribution. |
| Worker build differs/unknown | Reload the extension in `chrome://extensions`, then reload Messenger. |
| Content script differs | Reload the Messenger tab. Reopening terminal alone cannot replace its script. |
| No observed page | Open or reload Messenger. No claim is made about whether an unobserved tab exists. |
| Old observation | Inspect the tab/browser suspension state. Do not infer a send failed or retry it. |
| Editor absent/read-only | Inspect the current conversation/editor; no forced-focus gate was added. |

For source upgrades, `bun run build:info` regenerates `generated/runtime-build.json` and `extension/build-info.js`. Source startup/test commands and binary builds do this automatically. Regenerate **before** reloading the extension, then reload the Messenger page. Each already-running component keeps its previously loaded identity until replaced. `BUILD.json` accompanies each distribution and SDK.

IDs are deterministic SHA-256 prefixes over runtime sources, manifest, package and lockfile, normalized for CRLF/LF. They exclude generated outputs, tests and docs. They identify intended build inputs, not authenticated binaries or signing provenance.

Health contains no message bodies, participant names, tokens or disk paths. It does include thread/tab IDs and connection identifiers: review/redact before sharing. `doctor` additionally includes the local state-directory path. Normal transcript/API data remains private and untrusted.

## Browser reliability gate

```sh
bun install --frozen-lockfile
bun run test
bun x playwright install --with-deps chromium
bun run test:browser
bun run test:soak -- --seconds 60
# Explicit longer local fixture run (not executed by normal CI):
bun run test:soak -- --seconds 1800
```

The Playwright test uses real headless Chromium against a local synthetic page. It runs actual content-script DOM selection/input/click code and a real daemon/API/SSE, with **simulated** worker/native transport. It never registers the production host, loads an account, or sends network requests to Facebook. Outgoing requests are restricted to the local fixture origin; daemon credentials/state are isolated in a temporary directory. The synthetic HTML is not React/Lexical or a faithful Messenger implementation.

Scenarios: stale script identity/reload, 17-second real idle subscription, successive and intentionally identical sends, temporary-to-final IDs, single insertion/click per successful intention, preserving a different draft, simulated 600 ms preparation timer delay, closing one of two subscribers, native reconnect, daemon restart, cache rehydration and no send replay. Longer soak rounds are explicit and bounded to at most 3,600 seconds. DOM rows and observer records are bounded.

A separate test loads a synthetic unpacked extension with the quick installer's generated manifest public key in a temporary Chromium profile and verifies the browser-assigned ID matches the precomputed registration ID. This fixture has no native-messaging permission, Messenger content scripts or account; it does not register a production native host.

`test-results/browser/report.json` contains the test status and a metadata attachment: build, duration, expected/observed clicks, logical-message and subscription counts. No account data is used. Reports are ignored by Git. CI runs the bounded gate on its Windows/Linux matrix; changes to workflow do not imply hosted checks have passed.

A local fixture pass does **not** validate real Messenger, production Chrome extension/native-host installation, real background-tab throttling/freeze, long-running account sessions or Linux execution on a Windows machine. The compiled smoke check separately exercises actual host-platform binaries/native framing and Node SDK subscription cancellation. Keep these claims separate.
