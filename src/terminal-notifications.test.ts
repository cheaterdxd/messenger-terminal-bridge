import { expect, test } from "bun:test";
import { TerminalNotifications } from "./terminal-notifications.ts";
import type { ChatMessage, PageSnapshot, ThreadSummary } from "./shared.ts";

const thread = (id = "t1", unread = false): ThreadSummary => ({ id, title: `Synthetic ${id}`, href: `https://example.invalid/t/${id}`, unread });
const message = (id: string, threadId = "t1", sender = "Synthetic peer"): ChatMessage => ({ id, threadId, sender, text: "Synthetic text", observedAt: 1 });
const snapshot = (threads: ThreadSummary[], messages: ChatMessage[] = []): PageSnapshot => ({
  type: "page_snapshot", url: "https://example.invalid/messages", activeThreadId: "t1", threads, messages,
});

test("cached history and existing unread conversations initialize quietly and stay acknowledged on reconnect", () => {
  const alerts = new TerminalNotifications({ bellEnabled: true });
  const state = { threads: [thread("t1", true)], messages: [message("history")] };
  alerts.baseline(state);
  expect(alerts.summary).toEqual({ conversations: 1, bellEnabled: true });
  expect(alerts.message(message("history"))).toBe(false);
  alerts.clear();
  alerts.baseline(state);
  expect(alerts.summary.conversations).toBe(0);
  expect(alerts.snapshot(snapshot(state.threads, state.messages))).toBe(false);
  expect(alerts.message(message("history"))).toBe(false);
  expect(alerts.summary.conversations).toBe(0);
});

test("a live message rings once even though its page snapshot arrives first", () => {
  const alerts = new TerminalNotifications({ bellEnabled: true });
  alerts.baseline({ threads: [thread()], messages: [message("history")] });
  expect(alerts.snapshot(snapshot([thread()], [message("history"), message("arrival")]))).toBe(false);
  expect(alerts.message(message("arrival"))).toBe(true);
  expect(alerts.message({ ...message("arrival"), text: "Edited synthetic text" })).toBe(false);
  expect(alerts.message(message("self", "t1", "You"))).toBe(false);
  expect(alerts.summary.conversations).toBe(1);
  expect(alerts.threadIds).toEqual(["t1"]);
});

test("only observed read-to-unread transitions ring; virtualized rows and missing unread flags stay quiet", () => {
  const alerts = new TerminalNotifications({ bellEnabled: true });
  alerts.baseline({ threads: [thread()], messages: [] });
  expect(alerts.snapshot(snapshot([thread("t1", true)]))).toBe(true);
  expect(alerts.snapshot(snapshot([thread("t1", true)]))).toBe(false);
  expect(alerts.snapshot(snapshot([thread("t2", true)]))).toBe(false);
  expect(alerts.summary.conversations).toBe(2);
  alerts.clear();
  expect(alerts.snapshot(snapshot([{ ...thread(), unread: undefined }]))).toBe(false);
  expect(alerts.snapshot(snapshot([]))).toBe(false);
  expect(alerts.snapshot(snapshot([thread("t1", true), thread("t2", true)]))).toBe(false);
  expect(alerts.summary.conversations).toBe(0);
});

test("sidebar and message notifications share a cooldown, while every conversation still gets a badge", () => {
  let now = 0;
  const alerts = new TerminalNotifications({ bellEnabled: true, now: () => now });
  alerts.baseline({ threads: [thread(), thread("t2")], messages: [message("history")] });
  expect(alerts.snapshot(snapshot([thread("t1", true)]))).toBe(true);
  expect(alerts.message(message("arrival"))).toBe(false);
  now = 100;
  expect(alerts.message(message("other", "t2"))).toBe(false);
  now = 2999;
  expect(alerts.message(message("burst"))).toBe(false);
  expect(alerts.summary.conversations).toBe(2);
  now = 3000;
  expect(alerts.message(message("later"))).toBe(true);
});

test("sound is opt-in and toggling or clearing does not replay a backlog", () => {
  let now = 0;
  const alerts = new TerminalNotifications({ now: () => now });
  alerts.baseline({ threads: [thread()], messages: [] });
  expect(alerts.message(message("muted"))).toBe(false);
  expect(alerts.summary).toEqual({ conversations: 1, bellEnabled: false });
  alerts.setBell(true);
  expect(alerts.message(message("muted"))).toBe(false);
  expect(alerts.message(message("fresh"))).toBe(true);
  alerts.setBell(false);
  now = 4000;
  expect(alerts.message(message("muted-again"))).toBe(false);
  alerts.clear();
  alerts.setBell(true);
  expect(alerts.message(message("muted-again"))).toBe(false);
  expect(alerts.summary.conversations).toBe(0);
  expect(alerts.message(message("new-after-clear"))).toBe(true);
  expect(alerts.summary.conversations).toBe(1);
});

test("the first loaded history batch stays quiet even when its initial conversation DOM was empty", () => {
  const alerts = new TerminalNotifications({ bellEnabled: true });
  alerts.baseline({ threads: [thread()], messages: [] });
  expect(alerts.snapshot(snapshot([thread()]))).toBe(false);
  expect(alerts.snapshot(snapshot([thread()], [message("old-1"), message("old-2")]))).toBe(false);
  expect(alerts.message(message("old-1"))).toBe(false);
  expect(alerts.message(message("old-2"))).toBe(false);
  expect(alerts.summary.conversations).toBe(0);
  expect(alerts.snapshot(snapshot([thread()], [message("old-2"), message("new")]))).toBe(false);
  expect(alerts.message(message("new"))).toBe(true);
});

test("a first snapshot without daemon state is also a silent baseline", () => {
  const alerts = new TerminalNotifications({ bellEnabled: true });
  expect(alerts.snapshot(snapshot([thread("t1", true)], [message("history")]))).toBe(false);
  expect(alerts.message(message("history"))).toBe(false);
  expect(alerts.message(message("new"))).toBe(true);
});

test("reconnect caches suppress replay without resetting existing alerts or losing later live arrivals", () => {
  let now = 0;
  const alerts = new TerminalNotifications({ bellEnabled: true, now: () => now });
  alerts.baseline({ threads: [thread(), thread("t2")], messages: [message("old")] });
  expect(alerts.message(message("arrival"))).toBe(true);
  now = 10_000;
  alerts.baseline({ threads: [thread(), thread("t2", true)], messages: [message("old"), message("arrival"), message("offline", "t2")] });
  expect(alerts.summary.conversations).toBe(2);
  expect(alerts.message(message("arrival"))).toBe(false);
  expect(alerts.message(message("offline", "t2"))).toBe(false);
  expect(alerts.message(message("fresh", "t2"))).toBe(true);
});

test("message IDs are scoped to their conversation and known self messages never become alerts after relabelling", () => {
  let now = 0;
  const alerts = new TerminalNotifications({ bellEnabled: true, now: () => now });
  alerts.baseline({ threads: [thread(), thread("t2")], messages: [message("self", "t1", "You")] });
  expect(alerts.message(message("self", "t1", "Other"))).toBe(false);
  expect(alerts.message(message("same-id", "t1"))).toBe(true);
  now = 3000;
  expect(alerts.message(message("same-id", "t2"))).toBe(true);
  expect(alerts.threadIds).toEqual(["t1", "t2"]);
});
