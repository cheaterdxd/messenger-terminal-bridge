import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { RUNTIME_BUILD } from "./runtime-build.ts";
// The VM exercises the worker's body; production loads this same identity via
// the build-info side-effect module before executing it.
const source = readFileSync(new URL("../extension/service-worker.js", import.meta.url), "utf8").replace(/^import "\.\/build-info\.js";\r?\n/, "");
function setup() {
  const ports: any[] = [];
  const timers: { callback: () => void; delay: number }[] = [];
  const sent: any[] = [];
  let pageMessage: any, installed: any, removed: any;
  runInNewContext(source, { URL, __FBTERM_BUILD__: RUNTIME_BUILD, console: { warn() {} }, setTimeout(callback: () => void, delay: number) { timers.push({ callback, delay }); return timers.length; },
    chrome: { runtime: {
      connectNative() { const port = { posted: [] as any[], onMessage: { addListener(fn: any) { (port as any).message = fn; } }, onDisconnect: { addListener(fn: any) { (port as any).disconnect = fn; } }, postMessage(value: any) { port.posted.push(value); } }; ports.push(port); return port; },
      onMessage: { addListener(fn: any) { pageMessage = fn; } }, onInstalled: { addListener(fn: any) { installed = fn; } }, onStartup: { addListener() {} },
    }, tabs: { sendMessage(tabId: number, command: any) { sent.push({ tabId, command }); return Promise.resolve(); }, onRemoved: { addListener(fn: any) { removed = fn; } } } },
  });
  return { ports, timers, sent, page: (value: any, sender = { tab: { id: 7 }, frameId: 0, url: "https://www.facebook.com/messages/t/t1" }) => pageMessage(value, sender), install: () => installed(), remove: (id: number) => removed(id) };
}
test("native failure backoff is not reset by port creation, only by a daemon command", () => {
  const app = setup(); app.install();
  app.ports[0].disconnect(); expect(app.timers[0].delay).toBe(500);
  app.timers[0].callback(); app.ports[1].disconnect(); expect(app.timers[1].delay).toBe(1000);
  app.timers[1].callback(); app.ports[2].message({ type: "browser_command", command: { type: "refresh" } });
  app.ports[2].disconnect(); expect(app.timers[2].delay).toBe(500);
});
test("health identifies the loaded worker/content separately, coalesces repeats and reannounces after reconnect", () => {
  const app = setup();
  const content = { ...RUNTIME_BUILD, buildId: "ffffffffffffffff" };
  const pageHealth = { threadId: "t1", editorAvailable: true, editorWritable: false, visibility: "hidden" };
  app.page({ type: "page_snapshot", activeThreadId: "t1", threads: [{ id: "t1" }], messages: [{ text: "SYNTHETIC_PAYLOAD" }], bridgeBuild: content, pageHealth });
  const reported = app.ports[0].posted.find((event: any) => event.type === "bridge_health" && event.content);
  expect(reported.worker).toEqual(RUNTIME_BUILD);
  expect(reported.content).toEqual(content);
  expect(reported.page.editorWritable).toBe(false);
  expect(JSON.stringify(reported)).not.toContain("SYNTHETIC_PAYLOAD");
  app.page({ type: "bridge_heartbeat", threadId: "t1", bridgeBuild: content, pageHealth });
  expect(app.ports[0].posted.filter((event: any) => event.type === "bridge_health" && event.content)).toHaveLength(1);
  app.ports[0].disconnect();
  app.page({ type: "bridge_heartbeat", threadId: "t1", bridgeBuild: content, pageHealth });
  expect(app.ports[1].posted.filter((event: any) => event.type === "bridge_health" && event.content)).toHaveLength(1);
});
test("non-Messenger or subframe senders cannot introduce runtime health", () => {
  const app = setup();
  const event = { type: "bridge_heartbeat", bridgeBuild: RUNTIME_BUILD };
  app.page(event, { tab: { id: 7 }, frameId: 0, url: "https://example.com/" });
  app.page(event, { tab: { id: 7 }, frameId: 1, url: "https://www.facebook.com/messages/t/t1" });
  expect(app.ports).toHaveLength(0);
});
test("validated heartbeat restores a lost tab map and closed tabs notify the daemon", () => {
  const app = setup();
  app.page({ type: "bridge_heartbeat" });
  expect(app.sent[0]).toEqual({ tabId: 7, command: { type: "refresh" } });
  app.page({ type: "page_snapshot", activeThreadId: "t1", threads: [{ id: "t1" }], messages: [] });
  app.remove(7);
  expect(app.ports[0].posted.at(-1).closedTabId).toBe(7);
});
