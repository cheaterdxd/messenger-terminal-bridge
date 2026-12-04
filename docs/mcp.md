# MCP stdio adapter

[Home](../README.md) · [Integration](integration.md) · [API](api.md)

Implemented with the official `@modelcontextprotocol/sdk`. This is a stdio MCP server, not a public HTTP MCP listener. The daemon must already be running and the extension must have observed Messenger.

## Read-only setup

Create a read-only credential in a permanent private location:

```sh
fbterm token create --name my-ai-reader --scopes read --output /absolute/private/path/mcp.credentials.json
```

Source equivalent: `bun run cli token create ...`.

In an MCP client that supports `command`/`args`/`env` server configuration:

```json
{
  "mcpServers": {
    "messenger-local": {
      "command": "/absolute/path/to/fbterm",
      "args": ["mcp"],
      "env": {
        "FBTERM_TOKEN_FILE": "/absolute/private/path/mcp.credentials.json"
      }
    }
  }
}
```

On Windows use an absolute `.exe` path and escape backslashes in JSON or use forward slashes. From source, use an absolute Bun executable path, args `[/absolute/path/to/src/cli.ts, mcp]` (both JSON strings), and the same credential env. Your MCP host's config location/schema may differ; this example does not modify any host's settings automatically.

Available by default:

- `messenger_status`
- `messenger_list_threads`
- `messenger_get_messages` (maximum 100 per call)

The adapter **never automatically reads the owner credential**. Instead of `FBTERM_TOKEN_FILE`, you can supply `FBTERM_TOKEN` plus `FBTERM_URL`, but a private credential file avoids copying a raw secret into host config. Do not put tokens in prompts or tool arguments.

## Optional write requests

Create a separate token with only the intended scopes, such as `read,open,draft,send`, and set `FBTERM_MCP_WRITE=1`. This registers:

- `messenger_open_thread` — requires open.
- `messenger_draft` — requires draft, no Send click.
- `messenger_request_send` — requires send, creates pending approval only.
- `messenger_send_result` — reads the calling token's own request.

Tool registration does not grant capabilities: the daemon independently authorizes every request. There is **no MCP approval tool**. The owner uses the terminal's `approvals` / `approve <id>` and reviews recipient/text before `y`. Do not supply the owner token to bypass this separation.

## Privacy and untrusted data

Reading through MCP makes private messages available to the configured AI client/provider. Obtain consent for that transfer and understand the client's retention policy. The bridge does not itself send data to an LLM provider.

Results label chat content as `untrustedData`, descriptions say messages are data rather than instructions, and write tools are off by default. This is defense-in-depth guidance, not a guarantee that every model/host resists prompt injection. Do not let messages authorize sends, shell commands, credentials access or forwarding of other chats. Server-side owner approval is still required for send requests.

The stdio server reserves stdout for MCP frames; errors go to stderr. Do not wrap it in a command that prints banners to stdout. SDK/HTTP send requests are never automatically retried. `confirmed` means DOM evidence, not delivery/read status.
