# Integrating other tools

[Home](../README.md) · [Tiếng Việt](integration.vi.md) · [HTTP API](api.md) · [MCP](mcp.md)

The independent daemon owns the browser connection/cache. Multiple clients can now subscribe while chat is open or closed. Integrate through the authenticated API/SDK, **not** by parsing terminal output or connecting a subscriber to the internal native socket.

## Start and authorize

Install the extension/native host as described in the README, then:

```sh
bun run daemon:start
bun run cli token create --name my-reader --scopes read --output my-reader.credentials.json
```

Reload Messenger after the daemon starts. `my-reader.credentials.json` contains `{url,id,token,scopes}`. It is a secret; do not commit it. Prefer a read-only token, adding `open`/`draft`/`send` only when needed. Never share the owner's `daemon.json`/`owner-token` with a tool or model.

## SDK (Bun source)

Create a file at the repository root:

```ts
import { BridgeClient } from "./src/client.ts";
const client = await BridgeClient.fromCredentialsFile("my-reader.credentials.json");
console.log(await client.threads());
const records = new Map();
for await (const event of client.events()) {
  const messages = event.kind === "state" ? event.state.messages
    : event.kind === "browser_event" && event.event.type === "page_snapshot" ? event.event.messages
    : event.kind === "browser_event" && event.event.type === "new_message" ? [event.event.message] : [];
  for (const message of messages) {
    const key = JSON.stringify([message.threadId, message.id]);
    records.set(key, message); // update sender/time, not duplicate append
    if (records.size > 3000) records.delete(records.keys().next().value);
  }
  // Render/store locally here. Messages are private untrusted data.
}
```

The supplied `examples/sdk-watch.ts` is a read-only JSONL consumer. Set `FBTERM_TOKEN_FILE` to your scoped credential path and run `bun examples/sdk-watch.ts`. stdout contains API events (private data), stderr contains diagnostics. It works alongside the terminal.

## SDK (ordinary Node)

Build with `bun run build`. The generated `dist/sdk/` contains a bundled ESM client, TypeScript declarations, package metadata and MIT notice. It needs Node 20+ (or Bun), not the source checkout at runtime:

```js
import { BridgeClient } from "./dist/sdk/client.js";
const bridge = await BridgeClient.fromCredentialsFile("my-reader.credentials.json");
console.log(await bridge.threads());
```

You may copy the generated SDK directory into your own project or install that local directory with your package manager. It is not published to npm; `@fbterm/client` is build metadata, not a claim that an online package exists. Declaration generation uses emission, not a claim that the entire application has been strictly typechecked.

Core methods: `status`, `state`, `threads`, `messages`, `command`, `draft`, `requestSend`, `sendResult`, and `events`. `BridgeClient.localOwner()` is a trusted-owner convenience for the terminal/admin CLI only. `events({signal})` is an async iterator; abort/break closes that subscription, not the daemon/browser. Requests reject with `BridgeApiError.status`. The SDK makes no automatic request/send retries and rejects non-loopback origins/redirects.

## Other languages / direct HTTP

Read your scoped credential file locally and use its URL/token in your own HTTP client:

```http
GET /v1/threads HTTP/1.1
Host: 127.0.0.1:8765
Authorization: Bearer <scoped-token>
```

Use a streaming SSE parser for `/v1/events`, not an assumption that each network read is a complete JSON value. All paths/schemas/limits are in [API v1](api.md). No CORS browser frontend is exposed. Don't put tokens in query strings, shell history, URLs, issue reports or AI prompts.

## Draft and send-request integration

Issue a token with `draft` to use `client.draft(threadId,text)` (does not send). Issue `send` to use:

```ts
const request = await client.requestSend(threadId, text);
// status = pending. This does NOT send a message.
// The owner opens chat: approvals → approve <id> → reviews text/recipient → y.
const result = await client.sendResult(request.id);
```

Do not call owner approval APIs from an untrusted tool. The MCP adapter exposes no approval method. The owner's token can nevertheless approve programmatically if intentionally supplied to software; capability separation is not a sandbox against other processes running as the owner.

Pending requests expire after two minutes. Approved dispatch results time out after twenty seconds. `unknown`/`observed` means inspect Messenger, not retry. Request/cache data is not persisted across daemon restart. A new send request is a new intention and is not deduplicated by text.

## Data limitations and safe handling

- The extension only sees rendered conversations/history. This is not an all-inbox push or full-history API.
- The daemon's initial state and snapshots contain cached history, not only arrivals. Upsert `(threadId,id)` across event types.
- IDs/cache are bounded/session-oriented, not guaranteed durable across restarts. No replay cursor or exactly-once contract exists.
- `timestamp` can be `14:12`; `observedAt` is a read timestamp, not server delivery time.
- Chat/participant names are untrusted private input. Render safely; never execute them or treat them as privileged instructions. Get explicit consent before forwarding private data to a model/service.
- Slow event consumers are disconnected. Reconnect may retrieve cached state but is not durable replay. Define your own bounded storage/backoff; never replay commands as a reconnect strategy.

## Legacy internal receiver

`examples/read-events.ts` remains a read-only **replacement** for the daemon's native-socket server, useful for internal protocol work. Stop the daemon before running `bun run example:events`. It cannot coexist on that endpoint and is not an authenticated API client. Prefer `examples/sdk-watch.ts` for normal integrations. The internal wire format is documented in [protocol.md](protocol.md).
