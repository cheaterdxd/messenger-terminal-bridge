import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const source = readFileSync(new URL("../extension/service-worker.js", import.meta.url), "utf8");
function setup() {
  const ports: any[] = [];
  const timers: { callback: () => void; delay: number }[] = [];
  const sent: any[] = [];
  let pageMessage: any, installed: any, removed: any;
  runInNewContext(source, { URL, console: { warn() {} }, setTimeout(callback: () => void, delay: number) { timers.push({ callback, delay }); return timers.length; },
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
test("validated heartbeat restores a lost tab map and closed tabs notify the daemon", () => {
  const app = setup();
  app.page({ type: "bridge_heartbeat" });
  expect(app.sent[0]).toEqual({ tabId: 7, command: { type: "refresh" } });
  app.page({ type: "page_snapshot", activeThreadId: "t1", threads: [{ id: "t1" }], messages: [] });
  app.remove(7);
  expect(app.ports[0].posted.at(-1).closedTabId).toBe(7);
});
