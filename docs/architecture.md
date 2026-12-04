# Architecture

[Home](../README.md) · [HTTP API](api.md) · [Integration](integration.md) · [Roadmap](roadmap.md)

## Implemented system

```mermaid
flowchart LR
  Page[Rendered Messenger DOM] <--> Content[extension/content.js]
  Content <--> Worker[extension/service-worker.js]
  Worker <-->|Native Messaging| Host[src/native-host.ts]
  Host <-->|OS-local JSONL| Daemon[src/daemon.ts]
  Daemon <-->|Authenticated HTTP v1 + SSE| Client[src/client.ts SDK]
  Client <--> Terminal[src/terminal.ts + terminal-ui.ts]
  Client <--> MCP[src/mcp-server.ts: stdio]
  Client <--> Tools[Other Node/Bun/API tools]
```

The daemon, not the terminal, owns the native endpoint, browser routes, cache, tokens, pending sends and event fan-out. Closing/reopening chat only closes/reopens an HTTP subscription. Native observation continues independently. Detached startup is a background process, not an installed OS service.

## File map

| File | Responsibility |
| --- | --- |
| `extension/content.js` | Semantic DOM reading, logical message IDs, editor/Send interaction, trace. |
| `extension/service-worker.js` | Page sender validation, tab metadata, Native Messaging lifecycle. |
| `src/native-host.ts` | Verify extension origin; native frames ↔ JSONL. |
| `src/shared.ts` | Internal browser command/event schemas and framing limits. |
| `src/platform.ts` | Shared Windows/Linux endpoint/config paths and source launcher generation. |
| `src/install.ts` | Source or binary host installation, HKCU/Linux manifest registration. |
| `src/daemon.ts` | Independent cache, authenticated loopback API/SSE, scoped tokens, unique tab routing, approval queue. |
| `src/daemon-config.ts` | Owner/scoped credential/discovery handling and private files. |
| `src/api-types.ts` | Versioned client event/state/send types. |
| `src/client.ts` | Node/Bun SDK, no send retry/auto-approval. |
| `src/terminal.ts` | Owner HTTP client, cached chat presentation and explicit confirmation UI. |
| `src/terminal-ui.ts` | Fixed input, scrollback, safe rendering and plain fallback. |
| `src/mcp-server.ts` | Read-only-by-default stdio MCP adapter; never exposes approval. |
| `src/cli.ts` | Chat, daemon lifecycle, install/unregister, scoped tokens and MCP entrypoints. |
| `scripts/build.ts` | Standalone main/native binaries and Node SDK/declarations/checksums. |
| `scripts/smoke-build.ts` | Isolated synthetic compiled lifecycle test. |

`examples/sdk-watch.ts` is the recommended read-only API integration. `examples/read-events.ts` is a legacy alternative native-socket server; stop the daemon before using it for internal protocol development.

## Observation and identity

The content script scopes DOM around the composer and prefers semantic message envelopes (`aria-roledescription="tin nhắn"` / `"message"`, sender/text `aria-label`). Native IDs are preferred. Bounded alias reconciliation preserves a logical ID when an unchanged node gets a new raw ID, or a narrowly tracked outgoing echo is remounted. Equal text alone does not justify merging messages.

Snapshots/new-message notifications flow to the daemon. It upserts by `(threadId,id)` into a globally bounded 3,000-message cache and keeps up to 200 thread summaries. SSE clients receive initial cache plus live events. There is no persistent history database or replay cursor; sequence numbers are session-local ordering hints.

## External send lifecycle

```mermaid
sequenceDiagram
  participant Tool
  participant D as Daemon
  participant Owner as Owner terminal
  participant Page as Extension
  Tool->>D: POST /v1/sends (scoped send token)
  D-->>Tool: pending request ID, no browser action
  D-->>Owner: approval event
  Owner->>Owner: Review exact recipient/text; user confirms y
  Owner->>D: Approve once (owner credential)
  D->>D: Check expiry, consumed state and unique route
  D->>Page: One send_message to assigned native connection/tab
  Page->>Page: Preserve draft; yield after focus; resolve live editor; insert once; verify; click once
  Page-->>D: DOM result
  D-->>Tool: Result via poll/event
  D-->>Owner: Result via SSE
```

Editor preparation makes one best-effort focus request and yields once before re-reading the live, writable editor. It does not require the same paragraph node to survive several polls or impose a 1.5-second polling deadline: Chrome can throttle background timers beyond that deadline even when the DOM is unchanged. Route and existing-draft checks run again immediately before the single edit; live text is verified before Send.

Only the owner API credential can approve. A caller intentionally given that credential can approve programmatically; the trusted terminal supplies human review, not a cryptographic proof. MCP receives a scoped token and has no approval tool. Pending requests expire after two minutes; dispatched requests become unknown on disconnect/20-second timeout. Reconnect never replays a command.

Routes include trusted extension `tabId`, not a requester-supplied tab override. Multiple matching connections/tabs fail rather than broadcast. A send result must match the assigned connection/tab and thread. Closing a tab removes its route via extension metadata.

## Security boundaries

- Native origin checking authenticates the expected Chrome extension invocation. The internal OS-local socket itself has no per-client tokens and remains trusted-local; any process with the user's OS authority is outside the tool-token isolation boundary.
- HTTP binds only `127.0.0.1`; all endpoints require Bearer tokens. Browser Origin and mismatching Host headers are rejected. Scoped tokens are stored hashed, owner files are private, and revocation closes matching SSE clients.
- Windows profile permissions are relied on; hashed pipe names are not ACLs. Linux state/socket files use restricted modes.
- Message/cache/send state stays in RAM. Tokens/config persist locally. Shell output, SDK consumers, MCP providers and screenshots can still retain/disclose chat.
- Chat is untrusted data. Terminal rendering strips control sequences; MCP labels content untrusted, defaults read-only and omits approval. This does not guarantee a model ignores prompt injection.
- No cookie export, private Facebook API calls, all-inbox coverage, verified delivery or durable exactly-once sending is promised.

See [API](api.md), [security policy](../SECURITY.md) and [distribution](distribution.md) for details and limitations.
