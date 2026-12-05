import { isBrowserHealth, type BrowserHealthEvent } from "./runtime-health.ts";

export const HOST_NAME = "com.local.fbterm";
export const MAX_NATIVE_MESSAGE_BYTES = 1024 * 1024;
export const MAX_LOCAL_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_LENGTH = 10_000;

export type ThreadSummary = {
  id: string;
  title: string;
  href: string;
  unread?: boolean;
};

export type ChatMessage = {
  id: string;
  threadId: string;
  sender: string;
  text: string;
  timestamp?: string;
  observedAt: number;
};

export type PageSnapshot = {
  type: "page_snapshot";
  url: string;
  activeThreadId?: string;
  threads: ThreadSummary[];
  messages: ChatMessage[];
};

export type BridgeEvent =
  | BrowserHealthEvent
  | PageSnapshot
  | { type: "new_message"; message: ChatMessage }
  | { type: "send_result"; requestId: string; threadId: string; status: "confirmed" | "observed" | "unknown" | "failed"; error?: string }
  | { type: "notice"; message: string };

export type BrowserCommand =
  | { type: "open_thread"; threadId: string }
  | { type: "pick_send_button"; threadId: string }
  | { type: "set_trace"; threadId: string; enabled: boolean }
  | { type: "send_message"; threadId: string; text: string; requestId: string }
  | { type: "draft_message"; threadId: string; text: string }
  | { type: "refresh" };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isBrowserCommand(value: unknown): value is BrowserCommand {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  if (value.type === "refresh") return true;
  if (value.type === "set_trace") return typeof value.enabled === "boolean"
    && typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 512;
  if (value.type === "open_thread" || value.type === "pick_send_button") return typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 512;
  return (value.type === "send_message" || value.type === "draft_message")
    && typeof value.threadId === "string"
    && value.threadId.length > 0
    && value.threadId.length <= 512
    && (value.type === "draft_message" || (typeof value.requestId === "string"
      && value.requestId.length > 0
      && value.requestId.length <= 128))
    && typeof value.text === "string"
    && value.text.trim().length > 0
    && value.text.length <= MAX_TEXT_LENGTH;
}

function isChatMessage(value: unknown): value is ChatMessage {
  return isRecord(value)
    && typeof value.id === "string" && value.id.length > 0 && value.id.length <= 512
    && typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 512
    && typeof value.sender === "string" && value.sender.length <= 120
    && typeof value.text === "string" && value.text.length <= MAX_TEXT_LENGTH
    && typeof value.observedAt === "number" && Number.isFinite(value.observedAt)
    && (value.timestamp === undefined || typeof value.timestamp === "string");
}

function isThreadSummary(value: unknown): value is ThreadSummary {
  return isRecord(value)
    && typeof value.id === "string" && value.id.length > 0 && value.id.length <= 512
    && typeof value.title === "string" && value.title.length <= 180
    && typeof value.href === "string" && value.href.length <= 2_048
    && (value.unread === undefined || typeof value.unread === "boolean");
}

export function isBridgeEvent(value: unknown): value is BridgeEvent {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  if (value.type === "bridge_health") return isBrowserHealth(value);
  if (value.type === "notice") return typeof value.message === "string" && value.message.length <= 2_000;
  if (value.type === "new_message") return isChatMessage(value.message);
  if (value.type === "send_result") {
    return typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 128
      && typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 512
      && (value.status === "confirmed" || value.status === "observed" || value.status === "unknown" || value.status === "failed")
      && (value.error === undefined || (typeof value.error === "string" && value.error.length <= 2_000));
  }
  return value.type === "page_snapshot"
    && typeof value.url === "string" && value.url.length <= 4_096
    && (value.activeThreadId === undefined || (typeof value.activeThreadId === "string" && value.activeThreadId.length <= 512))
    && Array.isArray(value.threads) && value.threads.length <= 100 && value.threads.every(isThreadSummary)
    && Array.isArray(value.messages) && value.messages.length <= 100 && value.messages.every(isChatMessage);
}

export function encodeNativeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > MAX_NATIVE_MESSAGE_BYTES) throw new Error("Native message exceeds Chrome's 1 MiB host-to-extension limit");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class NativeFrameDecoder {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    const frames: unknown[] = [];
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32LE(0);
      if (length === 0 || length > 64 * 1024 * 1024) throw new Error(`Invalid native frame length: ${length}`);
      if (this.#buffer.length < length + 4) break;
      const bytes = this.#buffer.subarray(4, 4 + length);
      this.#buffer = this.#buffer.subarray(4 + length);
      frames.push(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    }
    return frames;
  }
}

export class JsonLineDecoder {
  #pending = "";
  #textDecoder = new TextDecoder("utf-8", { fatal: true });

  push(chunk: Buffer | string): unknown[] {
    if (typeof chunk === "string") chunk = Buffer.from(chunk, "utf8");
    const lines = (this.#pending + this.#textDecoder.decode(chunk, { stream: true })).split("\n");
    this.#pending = lines.pop() ?? "";
    if (Buffer.byteLength(this.#pending) > MAX_LOCAL_FRAME_BYTES) throw new Error("Local bridge frame exceeds 8 MiB");
    const complete = lines.filter(line => line.trim());
    if (complete.some(line => Buffer.byteLength(line) > MAX_LOCAL_FRAME_BYTES)) throw new Error("Local bridge frame exceeds 8 MiB");
    return complete.map(line => JSON.parse(line));
  }
}
