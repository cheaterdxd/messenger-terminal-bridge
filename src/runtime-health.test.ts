import { expect, test } from "bun:test";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { isBrowserHealth, summarizeHealth, type RuntimeHealth } from "./runtime-health.ts";

function healthy(): RuntimeHealth {
  return { schema: 1, daemon: RUNTIME_BUILD, native: [{ id: "n1", identity: RUNTIME_BUILD, runtime: "source" }],
    pages: [{ connectionId: "n1", tabId: 7, worker: RUNTIME_BUILD, content: RUNTIME_BUILD,
      page: { threadId: "t1", editorAvailable: true, editorWritable: true, visibility: "hidden" }, lastSeenAt: 100_000 }] };
}
test("a socket alone is not a loaded or writable Messenger page", () => {
  const report = healthy(); report.pages = [];
  expect(summarizeHealth(report, RUNTIME_BUILD).line).toContain("not observed");
  report.native[0].identity = undefined;
  expect(summarizeHealth(report, RUNTIME_BUILD).line).toContain("unknown");
});
test("stale content and worker builds produce different recovery advice", () => {
  const report = healthy();
  report.pages[0].content = { ...RUNTIME_BUILD, buildId: "ffffffffffffffff" };
  expect(summarizeHealth(report, RUNTIME_BUILD).action).toContain("Reload the Messenger tab");
  report.pages[0].worker = { ...RUNTIME_BUILD, buildId: "eeeeeeeeeeeeeeee" };
  expect(summarizeHealth(report, RUNTIME_BUILD).action).toContain("Reload the extension");
  report.daemon = { ...RUNTIME_BUILD, buildId: "dddddddddddddddd" };
  expect(summarizeHealth(report, RUNTIME_BUILD).action).toContain("restart daemon");
});
test("background visibility/focus is not an error and stale observations do not imply disconnection", () => {
  const report = healthy();
  expect(summarizeHealth(report, RUNTIME_BUILD, { now: 105_000 }).warning).toBe(false);
  expect(summarizeHealth(report, RUNTIME_BUILD, { now: 105_000 }).line).toContain("hidden");
  const stale = summarizeHealth(report, RUNTIME_BUILD, { now: 170_000 });
  expect(stale.warning).toBe(true);
  expect(stale.action).toContain("throttle/freeze");
  expect(stale.line).not.toContain("disconnected");
});
test("health does not substitute another conversation or hide ambiguous pages", () => {
  const report = healthy();
  expect(summarizeHealth(report, RUNTIME_BUILD, { now: 105_000, threadId: "other" }).line).toContain("not observed");
  report.pages.push({ ...report.pages[0], tabId: 8 });
  expect(summarizeHealth(report, RUNTIME_BUILD, { now: 105_000, threadId: "t1" }).line).toContain("Multiple pages");
});

test("health validates identities/page booleans and leaves unknown versions unknown", () => {
  expect(isBrowserHealth({ type: "bridge_health", worker: RUNTIME_BUILD })).toBe(true);
  expect(isBrowserHealth({ type: "bridge_health", worker: { ...RUNTIME_BUILD, buildId: "unbounded bad text" } })).toBe(false);
  expect(isBrowserHealth({ type: "bridge_health", worker: RUNTIME_BUILD, page: { editorAvailable: "yes" } })).toBe(false);
  expect(summarizeHealth(undefined, RUNTIME_BUILD).warning).toBe(true);
  expect(summarizeHealth({ ...healthy(), schema: 2 } as any, RUNTIME_BUILD).line).toContain("unknown");
});
