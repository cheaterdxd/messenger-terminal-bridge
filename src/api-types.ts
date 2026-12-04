import type { RuntimeHealth } from "./runtime-health.ts";
import type { BridgeEvent, BrowserCommand, ChatMessage, ThreadSummary } from "./shared.ts";
export const API_VERSION = 1;
export const SCOPES = ["read", "open", "draft", "send"] as const;
export type Scope = typeof SCOPES[number];
export type SendRecord = {
  id: string; threadId: string; text: string; requestedBy: string;
  status: "pending" | "dispatched" | "expired" | "confirmed" | "observed" | "unknown" | "failed";
  createdAt: number; expiresAt: number; error?: string;
};
export type DaemonState = { connected: boolean; connections: number; activeThreadId?: string; threads: ThreadSummary[]; messages: ChatMessage[]; health?: RuntimeHealth };
export type ApiEvent = { version: 1; sequence: number } & (
  | { kind: "state"; state: DaemonState }
  | { kind: "health"; health: RuntimeHealth }
  | { kind: "browser_event"; event: BridgeEvent }
  | { kind: "approval"; send: SendRecord }
);
export type SafeCommand = Exclude<BrowserCommand, { type: "send_message" }>;
