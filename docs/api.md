# Local HTTP API v1

[Home](../README.md) · [SDK integration](integration.md) · [MCP](mcp.md)

Implemented by `src/daemon.ts`; types in `src/api-types.ts`, client in `src/client.ts`. Default origin: `http://127.0.0.1:8765`. Change the port with `fbterm daemon run --port <port>`. The server binds only IPv4 loopback, rejects any `Origin` header and non-matching Host headers, and offers no browser CORS access.

## Authentication and capabilities

Every endpoint, including status and SSE, requires:

```http
Authorization: Bearer <64-hex-character-token>
```

No query-string tokens. Responses are `Cache-Control: no-store`; credentials are never redirected by the SDK. JSON writes use `Content-Type: application/json`; the server limits bodies to 64 KiB.

The daemon stores owner credentials in its private state directory (`owner-token`, and discovery `daemon.json`). The owner can issue/revoke scoped client tokens; only hashes of scoped tokens are saved in `clients.json`. Linux modes are restricted; Windows relies on the user's profile permissions, not a custom ACL/sandbox. Processes running as that same OS user can still read profile files. These tokens are not isolation from a malicious same-user process.

| Capability | Allows |
| --- | --- |
| `read` | Cache/state/messages and event subscription. |
| `open` | Open, refresh, trace and manual button-selection commands. |
| `draft` | Prepare a draft without sending. |
| `send` | Queue a send request; read that client's own requests. Never approve. |
| Owner credential | All capabilities, token management, queue review/approval and shutdown. Not issued to normal tools. |

Generate credentials with `fbterm token create --name TOOL --scopes read --output tool.credentials.json`. The token is returned once; treat the output/file as secret. Revoke with `fbterm token revoke <id>`. Revocation also disconnects that client's current SSE streams, including when saving the revocation fails. Requests waiting for a JSON body re-check authorization before acting. If token persistence fails, HTTP 500 means disk state was not successfully updated: the token is denied in the running daemon but may still exist on disk. Repair storage and retry revocation successfully before restarting; do not treat 500 as durable revocation. Existing in-flight browser commands are not undone by revocation.

## Endpoints

| Method/path | Authorization | Result |
| --- | --- | --- |
| `GET /v1/status` | Any valid token | Version, browser connection count and caller's own capabilities. |
| `GET /v1/state` | read | Current connection, active thread, bounded cached threads/messages and optional health report. |
| `GET /v1/health` | read | Schema-1 runtime identities, connections and page/editor observations. |
| `GET /v1/threads` | read | Cached thread summaries. |
| `GET /v1/threads/:id/messages` | read | Cached messages; URL-encode the thread ID. |
| `GET /v1/events` | read | SSE, initial state then live events. |
| `POST /v1/commands` | open or draft | Validated safe command; sends are rejected here. |
| `POST /v1/sends` | send | Create pending request from `{threadId,text}`; no browser write occurs. |
| `GET /v1/sends/:id` | Requester or owner | Current request/result. |
| `GET /v1/approvals` | Owner | Pending requests for human review. |
| `POST /v1/sends/:id/approve` | Owner | Consume approval once, route one browser command. |
| `POST /v1/tokens` | Owner | `{name,scopes}` → `{id,token,scopes}`. |
| `GET /v1/tokens` | Owner | Token metadata, never raw secrets or hashes. |
| `DELETE /v1/tokens/:id` | Owner | Revoke scoped token. |
| `POST /v1/shutdown` | Owner | Acknowledge, then stop daemon and subscribers. |

Safe commands retain the internal shapes: `refresh`, `open_thread`, `draft_message`, `pick_send_button`, `set_trace`. Requester-supplied `tabId`/extra transport fields are stripped; the daemon owns routing. Drafts require `draft`; other safe commands require `open`.

Typical statuses: `400` invalid payload, `401` missing/revoked token, `403` denied capability/origin/Host, `404` unknown route/request, `409` ambiguous browser routing, consumed approval or explicitly incompatible component protocol, `429` full approval queue, `503` disconnected/busy bridge. Errors are JSON `{error: "..."}`. No response indicates automatic retries are safe.

## Send lifecycle

```text
request → pending (up to 120s, in memory)
                 │ owner reviews exact thread + text and approves once
                 ▼
             dispatched (up to 20s)
                 ├── confirmed: outgoing DOM match
                 ├── observed: matching text + cleared composer, uncertain author
                 ├── unknown: timeout/disconnect/unverified result
                 └── failed: reported adapter failure
pending → expired if not approved
```

The owner HTTP credential can approve programmatically. Human consent is provided by the trusted owner UI (`approvals` / `approve <id>` in chat), not a proof attached to HTTP. Never give that credential to an agent.

Requests are immutable after creation. Duplicate approval returns 409; the same approval never dispatches twice. Creating two requests is two intentions and can lead to two messages. There is no durable idempotency store or exactly-once delivery. After restart, a missing record does not imply it was never dispatched.

Routing uses the native-host connection plus trusted extension tab metadata. Multiple matches are rejected before dispatch, not broadcast. A tab with a dispatched send rejects another approval until the first has a result/timeout; it does not queue a hidden retry. A result is accepted only from the assigned connection/tab and thread. Disconnect/timeout becomes `unknown`; reconnect does not replay the command.

## Event stream

```text
event: bridge
data: {"version":1,"sequence":1,"kind":"state","state":{"connected":false,"connections":0,"threads":[],"messages":[]}}

```

`ApiEvent` variants:

- `state`: initial cache on subscription and browser connection changes.
- `browser_event`: validated internal `BridgeEvent` (`page_snapshot`, `new_message`, `send_result`, `notice`).
- `approval`: owner subscribers only, containing a new pending request.
- `health`: runtime metadata only, updated as component observations arrive. This is additive to API v1; clients must ignore unknown event kinds. Initial `state.health` supplies the same schema when supported.

The SDK exposes `health()`. Its SSE iterator cancels both fetch and its body reader on abort, including when a transport does not release a pending body read. Closing one subscription does not close other subscribers or the native bridge.

Health reports have `schema: 1`, `daemon: {version,buildId,protocol}`, `native: [{id,identity?,runtime?}]` and `pages: [{connectionId,tabId?,worker?,content?,page?,lastSeenAt}]`. A page observation has optional `threadId`, `editorAvailable`, `editorWritable` and `visibility`; `lastSeenAt` is daemon receive time. Worker-only entries have no `content`/`page` and are not evidence of a loaded tab. Metadata may be absent for legacy components. IDs/hashes are diagnostic, not authentication. Different builds remain usable when wire-compatible; explicit protocol mismatch blocks mutating dispatch, not read-only health inspection. See [runtime health](runtime-health.md) for freshness and recovery semantics.

Heartbeats are SSE comments every 15 seconds. After authentication, the SSE request is explicitly exempted from Bun's normal HTTP idle timeout; otherwise the 10-second default can close it before the first heartbeat. Other HTTP requests retain their normal timeout policy. Maximum 32 subscribers; slow consumers are disconnected rather than given an unbounded queue (64 queued frames). Reconnect obtains current cached state, **not a replay log**. Sequence numbers are daemon-session ordering hints and can have gaps; `Last-Event-ID` replay is not implemented.

Cache limits: 200 thread summaries and 3,000 message records globally. Consumers should upsert `(threadId,id)` and handle metadata refinements. Missing entries are not deletion events. A snapshot can overlap `new_message`; outgoing messages normally arrive in snapshots. `timestamp` may be a localized clock; `observedAt` is DOM observation time. Identity and caches are session-local/bounded.

The SDK does not automatically reconnect or retry commands. The terminal reconnects only the event stream and restores state; it never replays a send. If reconnecting your own stream, define your own backoff and private-data retention policy.
