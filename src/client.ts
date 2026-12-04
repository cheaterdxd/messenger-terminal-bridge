import { readFile } from "node:fs/promises";
import { readConnection } from "./daemon-config.ts";
import type { ApiEvent, DaemonState, SafeCommand, Scope, SendRecord } from "./api-types.ts";
import type { ChatMessage, ThreadSummary } from "./shared.ts";
export type { ApiEvent, DaemonState, SafeCommand, Scope, SendRecord } from "./api-types.ts";
export type { ChatMessage, ThreadSummary } from "./shared.ts";

export class BridgeApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
/** Source SDK; no background process is launched and no send is auto-approved. */
export class BridgeClient {
  readonly url: string;
  constructor(options: { url: string; token: string }) {
    const url = new URL(options.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("BridgeClient requires a loopback HTTP origin");
    if (!/^[a-f0-9]{64}$/.test(options.token)) throw new Error("Invalid token format");
    this.url = url.origin;
    this.#token = options.token;
  }
  readonly #token: string;
  /** Trusted-owner convenience only. External tools should receive a scoped token. */
  static async localOwner(stateDir?: string) { return new BridgeClient(await readConnection(stateDir)); }
  static async fromCredentialsFile(path: string) {
    try { return new BridgeClient(JSON.parse(await readFile(path, "utf8"))); }
    catch { throw new Error("Cannot load the scoped credential file. Inspect its existence/format privately; no file contents were logged."); }
  }
  async request<T = any>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    if (!path.startsWith("/v1/")) throw new Error("Use a versioned API path");
    const response = await fetch(this.url + path, {
      method: options.method || "GET", redirect: "error", signal: options.signal || AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${this.#token}`, ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const value = await response.json() as any;
    if (!response.ok) throw new BridgeApiError(response.status, value.error || `HTTP ${response.status}`);
    return value as T;
  }
  status() { return this.request<{ version: 1; connected: boolean; connections: number; principal: { id: string; scopes: Scope[]; admin: boolean } }>("/v1/status"); }
  state() { return this.request<DaemonState>("/v1/state"); }
  threads() { return this.request<ThreadSummary[]>("/v1/threads"); }
  messages(threadId: string) { return this.request<ChatMessage[]>(`/v1/threads/${encodeURIComponent(threadId)}/messages`); }
  command(command: SafeCommand) { return this.request("/v1/commands", { method: "POST", body: command }); }
  draft(threadId: string, text: string) { return this.command({ type: "draft_message", threadId, text }); }
  requestSend(threadId: string, text: string) { return this.request<SendRecord>("/v1/sends", { method: "POST", body: { threadId, text } }); }
  sendResult(id: string) { return this.request<SendRecord>(`/v1/sends/${encodeURIComponent(id)}`); }
  approvals() { return this.request<SendRecord[]>("/v1/approvals"); }
  /** Owner-only. Call only after the owner explicitly reviews recipient AND text. */
  approveSend(id: string) { return this.request<SendRecord>(`/v1/sends/${encodeURIComponent(id)}/approve`, { method: "POST" }); }
  createToken(name: string, scopes: Scope[]) { return this.request<{ id: string; token: string; scopes: Scope[] }>("/v1/tokens", { method: "POST", body: { name, scopes } }); }
  revokeToken(id: string) { return this.request(`/v1/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  async *events(options: { signal?: AbortSignal } = {}): AsyncGenerator<ApiEvent> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(this.url + "/v1/events", { headers: { Authorization: `Bearer ${this.#token}` }, redirect: "error", signal: controller.signal });
      if (!response.ok) throw new BridgeApiError(response.status, `Event stream HTTP ${response.status}`);
      if (!response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("Invalid event stream");
      reader = response.body!.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let pending = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = pending.indexOf("\n\n")) >= 0) {
          const frame = pending.slice(0, boundary); pending = pending.slice(boundary + 2);
          const data = frame.split("\n").filter(line => line.startsWith("data: ")).map(line => line.slice(6)).join("\n");
          if (data) { const event = JSON.parse(data); if (event.version !== 1) throw new Error("Unsupported event version"); yield event as ApiEvent; }
        }
        if (pending.length > 64 * 1024 * 1024) throw new Error("Oversized SSE frame");
      }
    } finally {
      controller.abort(); options.signal?.removeEventListener("abort", abort);
      await reader?.cancel().catch(() => {});
    }
  }
}
