# Current bridge protocol

[Home](../README.md) · [Integration](integration.md) · [Architecture](architecture.md)

Status: experimental, source-level protocol. Components now advertise internal protocol version 1 for diagnostics; this is not version negotiation or a compatibility guarantee for future versions. The authoritative schemas and validators are in [`src/shared.ts`](../src/shared.ts). This document describes the internal extension/native-host transport. Normal integrations use the implemented [HTTP API v1](api.md) instead of this trusted-local bus.

## Two transports, two envelopes

```text
Daemon / legacy local server        Native host                Extension
              │                         │                          │
 terminal_command {command} ─JSONL──────►│──Native frame───────────►│ browser_command {command}
              │                         │                          │
 browser_event {event} ◄────JSONL────────│◄──Native frame───────────│ BridgeEvent
```

### Local socket / named pipe

The daemon (or the legacy replacement reader) is the **server**. The terminal is now an HTTP client and does not own this endpoint. `native-host.ts` is its client. The endpoint is derived by `getBridgePaths()` in [`src/platform.ts`](../src/platform.ts):

- Linux: `~/.local/share/fbterm/bridge.sock`.
- Windows: `\\.\pipe\fbterm-<installation hash>`. The hash is the first 24 hexadecimal characters of SHA-256 of the lower-cased state-directory string; use the helper instead of duplicating this calculation.

Encoding: UTF-8, one JSON object followed by `\n`. A read may contain a partial object, partial UTF-8 character, or several frames. Use a streaming decoder such as `JsonLineDecoder`; one socket read is **not** one message.

Server to native host:

```json
{"type":"terminal_connected"}
{"type":"terminal_command","command":{"type":"refresh"}}
```

`terminal_connected` is a marker ignored by the native host, not an authenticated handshake or acknowledgement.

Native host to server:

```json
{"type":"native_hello","identity":{"version":"0.2.0","buildId":"0123456789abcdef","protocol":1},"runtime":"binary"}
{"type":"browser_event","event":{"type":"notice","message":"Example notice"}}
```

`native_hello` is optional for legacy peers and reports the loaded host build (`source`/`binary`). It is diagnostic, not authentication or an acknowledgement. The daemon does not infer an identity from an ordinary socket.

This internal endpoint is not a subscriber API. The daemon validates `browser_event` frames from connected native hosts and selects one connection/tab for a command. External applications subscribe through authenticated HTTP/SSE. The native bus itself remains trusted-local, not multi-tenant.

### Chrome Native Messaging

UTF-8 JSON prefixed with a four-byte little-endian body length on the supported Windows/Linux installations. Native-host stdout is reserved for frames; write diagnostics to stderr.

- Host → extension: `{"type":"browser_command","command": ...}`.
- Extension → host: a `BridgeEvent` directly, without the local `browser_event` envelope.
- The service worker may add `tabId` metadata. `tabId` is not part of the public command union. The daemon derives it from extension snapshots, strips caller-supplied overrides and adds the assigned tab only when dispatching internally. A notice with `closedTabId` removes a closed route.
- Chrome launches the native host with the extension origin; the host checks it against installed `config.json`.

## Commands

| `type` | Required fields | Behavior |
| --- | --- | --- |
| `refresh` | none | Force a DOM scan/snapshot. |
| `open_thread` | `threadId` | Click a conversation present in the loaded sidebar. |
| `draft_message` | `threadId`, `text` | Fill the composer, never click Send. Result is a notice. |
| `send_message` | `threadId`, `text`, `requestId` | Fill, verify, click once, observe DOM. |
| `pick_send_button` | `threadId` | Start manual button selection in the browser. Selection click is intercepted. |
| `set_trace` | `threadId`, `enabled` (boolean) | Enable/disable trace in the routed page. |

Example of a **local-transport** send frame, for reference (not used by the read-only example):

```json
{"type":"terminal_command","command":{"type":"send_message","threadId":"example-thread","text":"Hello","requestId":"example-request-1"}}
```

Thread IDs must be nonempty and at most 512 JavaScript string code units. Text must be nonblank and at most 10,000 code units. Send request IDs must be nonempty and at most 128 code units.

**The raw native protocol itself does not provide human consent.** Normal integrations must use the daemon's scoped send-request/owner-approval API. A custom raw server bypasses that layer and must enforce its own consent and capabilities. Request IDs are correlation fields, not deduplication/idempotency tokens. No transport-level guarantee prevents a caller from submitting the same send twice.

## Events

### `bridge_health`

The worker sends `{type:"bridge_health", worker:{version,buildId,protocol}, content?, page?, tabId?}`. Content identity/page observation are optional. The page fields are `threadId?`, `editorAvailable`, `editorWritable`, `visibility` (`visible`/`hidden`/`unknown`). Normal snapshots, heartbeats and send results carry additive `bridgeBuild`/`pageHealth` metadata from the loaded content script; the worker reports it separately and bounds repeat reports. There is no text, participant name, token or URL in this diagnostic event.

The daemon stamps observation receipt time, sanitizes metadata to known fields and publishes read-scoped HTTP `health` events rather than forwarding internal `bridge_health` as an ordinary browser event. Unknown legacy metadata does not become an assumed version. Explicit protocol mismatch blocks mutating dispatch on that route, while compatible differing build IDs only warn. See [runtime health](runtime-health.md).

### `page_snapshot`

```json
{
  "type": "page_snapshot",
  "url": "https://www.facebook.com/messages/t/example-thread",
  "activeThreadId": "example-thread",
  "threads": [{"id":"example-thread","title":"Example conversation","href":"https://www.facebook.com/messages/t/example-thread","unread":false}],
  "messages": [{"id":"example-message","threadId":"example-thread","sender":"You","text":"Hello","timestamp":"14:12","observedAt":1700000000000}]
}
```

`activeThreadId`, `unread` and `timestamp` are optional. A snapshot is a bounded view of rendered content, not a full account history or deletion log. At most 100 threads and 100 messages pass the current validator. A missing item does not necessarily mean it was deleted.

### `new_message`

```json
{"type":"new_message","message":{"id":"example-message","threadId":"example-thread","sender":"Example sender","text":"Hello","observedAt":1700000000000}}
```

The same message can appear in a snapshot and this event. Outgoing messages are normally observed through snapshots. Use `(threadId, id)` as a session-local upsert key. A sender/status refinement should update the same record.

`sender` can be `You`, a parsed participant name, or `Other` when the fallback reader cannot identify the author. `Other` is not proof the message was incoming. Display `timestamp` as supplied; it may be a localized time without a date or timezone. `observedAt` is an observation clock, not delivery confirmation.

### Send results

```json
{"type":"send_result","requestId":"example-request-1","threadId":"example-thread","status":"confirmed"}
```

| `status` | Meaning |
| --- | --- |
| `confirmed` | New matching text was found with an outgoing DOM cue. Not verified server delivery/read status. |
| `observed` | New matching text appeared and the composer cleared, but author direction was not identified. |
| `unknown` | A click was attempted but its result could not be verified; sending may have succeeded. Inspect before retrying. |
| `failed` | The adapter reported a failure before completing its click path. A draft may already have been filled; inspect the page before retrying. |

`error` is optional. An exception around an attempted DOM action is not a server-side transaction rollback. Never build an automatic retry policy from these labels alone.

### `notice`

```json
{"type":"notice","message":"Example notice"}
```

Human-readable diagnostics, draft results and trace output; not a stable structured response API. Do not parse notice wording as a machine contract. Trace hashes/lengths are debugging data, not authorization credentials or proof of user identity.

## Framing and resource limits

| Boundary | Current implementation |
| --- | --- |
| Native host → extension | Encoder caps body at 1 MiB. |
| Extension → native host | Decoder rejects empty frames and lengths above 64 MiB; payloads are then schema-validated. |
| Local JSONL decoder | Rejects complete or pending records above 8 MiB. |
| Daemon's local command writer | Validates bounded commands; refuses a socket with more than 1 MiB queued output. |
| Native-host event writer | Uses JSONL; the local decoder's 8 MiB limit applies at the receiver. |
| Notice/error text | Validator permits up to 2,000 code units. |

The local decoder has a different limit from the native encoder. Do not infer one universal frame cap, and do not allocate memory based on unvalidated peer lengths. Malformed JSON/UTF-8 closes the affected path in the current applications; there is no negotiated error-response schema.

## Lifecycle and compatibility

- Native Messaging connection, socket connection and loaded Messenger tab are separate states. A connected local socket alone does not prove a page is available.
- The service worker reconnects the native host; there is no durable queue guaranteeing delivery of events emitted while disconnected.
- Start the local server before reloading Messenger. Request `refresh` and/or reload after reconnect; there is no replay cursor.
- IDs are bounded and maintained in memory. Temporary → final DOM IDs are reconciled where evidence permits; this is not a permanent message database identifier contract.
- Use a unique request ID for each intended send. Do not retry one just because the result is missing.
- The implemented daemon's external API has explicit v1 paths, Bearer authentication and capability checks. Do not expose this internal transport directly to other users or networks.
