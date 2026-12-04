import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startDaemon } from "./daemon.ts";
import { BridgeClient } from "./client.ts";

for (const writes of [false, true]) test(`MCP stdio initializes, enforces scoped API calls and never exposes approval (writes=${writes})`, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "fbterm-mcp-test-"));
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\fbterm-mcp-${randomUUID()}` : join(stateDir, "bridge.sock");
  const daemon = await startDaemon({ stateDir, socketPath, port: 0 });
  const owner = new BridgeClient({ url: daemon.url, token: daemon.ownerToken });
  const issued = await owner.createToken("MCP test", writes ? ["read", "send"] : ["read"]);
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, "cli.ts"), "mcp"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), FBTERM_URL: daemon.url, FBTERM_TOKEN: issued.token, FBTERM_MCP_WRITE: writes ? "1" : "0", FBTERM_TOKEN_FILE: "" }, stderr: "pipe" });
  const client = new Client({ name: "fbterm-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    expect(tools).toContain("messenger_list_threads");
    expect(tools.some(name => name.includes("approve"))).toBe(false);
    expect(tools.includes("messenger_request_send")).toBe(writes);
    const result = await client.callTool({ name: "messenger_list_threads", arguments: {} });
    expect(JSON.parse((result.content as any)[0].text).untrustedData).toEqual([]);
    if (writes) {
      const request = await client.callTool({ name: "messenger_request_send", arguments: { threadId: "t1", text: "synthetic message" } });
      const record = JSON.parse((request.content as any)[0].text).untrustedData;
      expect(record.status).toBe("pending");
      expect(await owner.approvals()).toHaveLength(1);
      const draft = await client.callTool({ name: "messenger_draft", arguments: { threadId: "t1", text: "hello" } });
      expect(draft.isError).toBe(true); // no draft scope, even with write tools enabled
    }
  } finally {
    await client.close(); await transport.close(); await daemon.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}, 15_000);
