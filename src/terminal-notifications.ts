import type { ChatMessage, PageSnapshot, ThreadSummary } from "./shared.ts";

const MAX_MESSAGE_IDS = 6000;
const MAX_THREADS = 200;
const BELL_COOLDOWN_MS = 3000;

export type NotificationSummary = { conversations: number; bellEnabled: boolean };

// Session-local observations, not Messenger read receipts. Keep only IDs/flags;
// cached history and reconnect state must never produce an audible notification.
export class TerminalNotifications {
  private readonly seen = new Set<string>();
  private readonly unread = new Map<string, boolean>();
  private readonly primedThreads = new Set<string>();
  private readonly pending = new Set<string>();
  private ready = false;
  private enabled: boolean;
  private lastBell = -Infinity;
  private readonly now: () => number;

  constructor(options: { bellEnabled?: boolean; now?: () => number } = {}) {
    this.enabled = options.bellEnabled ?? false;
    this.now = options.now ?? (() => performance.now());
  }

  get summary(): NotificationSummary {
    return { conversations: this.pending.size, bellEnabled: this.enabled };
  }

  get threadIds(): string[] { return [...this.pending]; }

  setBell(enabled: boolean) { this.enabled = enabled; }

  clear() { this.pending.clear(); }

  baseline(state: { threads: ThreadSummary[]; messages: ChatMessage[] }) {
    this.updateThreads(state.threads);
    for (const message of state.messages) {
      this.remember(message);
      this.prime(message.threadId);
    }
    this.ready = true;
  }

  snapshot(snapshot: PageSnapshot): boolean {
    if (!this.ready) { this.baseline(snapshot); return false; }
    const changed = this.updateThreads(snapshot.threads);
    // A newly opened/loaded conversation's first message batch is history.
    // An empty initial DOM does not prime it before history finishes loading.
    const firstBatch = new Set(snapshot.messages.map(message => message.threadId)
      .filter(threadId => !this.primedThreads.has(threadId)));
    for (const message of snapshot.messages) {
      if (firstBatch.has(message.threadId) || message.sender === "You") this.remember(message);
      this.prime(message.threadId);
    }
    return changed && this.ring();
  }

  message(message: ChatMessage): boolean {
    const seen = this.seen.has(this.key(message));
    this.remember(message);
    if (!this.ready || seen || message.sender === "You") return false;
    this.prime(message.threadId);
    this.addPending(message.threadId);
    return this.ring();
  }

  private key(message: ChatMessage) { return JSON.stringify([message.threadId, message.id]); }

  private remember(message: ChatMessage) {
    this.seen.add(this.key(message));
    if (this.seen.size > MAX_MESSAGE_IDS) this.seen.delete(this.seen.values().next().value!);
  }

  private prime(threadId: string) {
    this.primedThreads.add(threadId);
    if (this.primedThreads.size > MAX_THREADS) this.primedThreads.delete(this.primedThreads.values().next().value!);
  }

  private addPending(threadId: string) {
    this.pending.add(threadId);
    if (this.pending.size > MAX_THREADS) this.pending.delete(this.pending.values().next().value!);
  }

  private updateThreads(threads: ThreadSummary[]): boolean {
    let changed = false;
    for (const thread of threads) {
      if (typeof thread.unread !== "boolean") continue;
      const previous = this.unread.get(thread.id);
      if (thread.unread && previous !== true) {
        this.addPending(thread.id);
        // Newly virtualized sidebar rows can already be unread. Display them
        // quietly; only an observed read -> unread change can ring the bell.
        if (previous === false) changed = true;
      }
      this.unread.delete(thread.id);
      this.unread.set(thread.id, thread.unread);
      if (this.unread.size > MAX_THREADS) this.unread.delete(this.unread.keys().next().value!);
    }
    return changed;
  }

  private ring(): boolean {
    const now = this.now();
    if (!this.enabled || now - this.lastBell < BELL_COOLDOWN_MS) return false;
    this.lastBell = now;
    return true;
  }
}
