export type RuntimeIdentity = { version: string; buildId: string; protocol: number };
export type PageObservation = { threadId?: string; editorAvailable: boolean; editorWritable: boolean; visibility: "visible" | "hidden" | "unknown" };
export type BrowserHealthEvent = { type: "bridge_health"; worker: RuntimeIdentity; content?: RuntimeIdentity; page?: PageObservation; tabId?: number };
export type RuntimeHealth = {
  schema: 1;
  daemon: RuntimeIdentity;
  native: { id: string; identity?: RuntimeIdentity; runtime?: "source" | "binary" }[];
  pages: { connectionId: string; tabId?: number; worker?: RuntimeIdentity; content?: RuntimeIdentity; page?: PageObservation; lastSeenAt: number }[];
};
export function isIdentity(value: any): value is RuntimeIdentity {
  return !!value && typeof value.version === "string" && /^[a-z0-9.+-]{1,40}$/i.test(value.version)
    && typeof value.buildId === "string" && /^[a-f0-9]{16}$/.test(value.buildId)
    && Number.isSafeInteger(value.protocol) && value.protocol > 0 && value.protocol <= 1000;
}
export function isPageObservation(value: any): value is PageObservation {
  return !!value && (value.threadId === undefined || (typeof value.threadId === "string" && value.threadId.length > 0 && value.threadId.length <= 512))
    && typeof value.editorAvailable === "boolean" && typeof value.editorWritable === "boolean"
    && ["visible", "hidden", "unknown"].includes(value.visibility);
}
export function isBrowserHealth(value: any): value is BrowserHealthEvent {
  return !!value && value.type === "bridge_health" && isIdentity(value.worker)
    && (value.content === undefined || isIdentity(value.content)) && (value.page === undefined || isPageObservation(value.page));
}
export function summarizeHealth(health: RuntimeHealth | undefined, expected: RuntimeIdentity, options: { now?: number; threadId?: string } = {}) {
  if (!health || health.schema !== 1 || !isIdentity(health.daemon) || !Array.isArray(health.native) || !Array.isArray(health.pages)) return { line: "Runtime health unknown", action: "Run health/doctor; an older daemon may need updating.", warning: true };
  if (health.daemon.protocol !== expected.protocol) return { line: "Daemon protocol incompatible", action: "Update/restart daemon before using this client.", warning: true };
  if (health.daemon.buildId !== expected.buildId) return { line: "Daemon is running a different build", action: "Review pending sends, then restart daemon to load this build.", warning: true };
  if (!health.native.length) return { line: "Daemon ok | Native disconnected", action: "Check native-host registration and open/reload Messenger.", warning: true };
  if (health.native.some(native => !native.identity)) return { line: "Daemon ok | Native build unknown", action: "Restart extension/native host; update installed binaries if needed.", warning: true };
  if (health.native.some(native => native.identity!.protocol !== expected.protocol || native.identity!.buildId !== expected.buildId)) return { line: "Daemon ok | Native differs", action: "Review pending sends, then update/restart the registered native host.", warning: true };
  const pages = health.pages.filter(page => options.threadId ? page.page?.threadId === options.threadId : true);
  if (options.threadId && !pages.length) return { line: "Native ok | Selected conversation not observed", action: "Inspect or open the selected conversation; another tab's editor is not evidence of its readiness.", warning: true };
  const candidates = pages;
  if (candidates.some(page => page.worker && (page.worker.protocol !== expected.protocol || page.worker.buildId !== expected.buildId))) return { line: "Native ok | Extension worker differs", action: "Reload the extension in chrome://extensions, then reload Messenger.", warning: true };
  if (candidates.some(page => !page.worker)) return { line: "Native ok | Worker build unknown", action: "Reload the extension, then reload Messenger to report worker/content identity.", warning: true };
  if (!candidates.length || candidates.every(page => !page.content)) return { line: "Native ok | Messenger page not observed", action: "Open or reload Messenger; socket connection alone is not page readiness.", warning: true };
  if (candidates.some(page => page.content && (page.content.protocol !== expected.protocol || page.content.buildId !== expected.buildId))) return { line: "Native ok | Content script differs", action: "Reload the Messenger tab to load the intended content-script build.", warning: true };
  if (options.threadId && candidates.length > 1) return { line: "Native ok | Multiple pages for selected conversation", action: "Keep the selected conversation in one connected tab; ambiguous routing cannot send safely.", warning: true };
  const observed = candidates.filter(page => page.content && page.page);
  if (!observed.length) return { line: "Versions known | Editor state unknown", action: "Reload Messenger to obtain page/editor observations.", warning: true };
  const latest = observed.reduce((a, b) => a.lastSeenAt >= b.lastSeenAt ? a : b);
  const age = Math.max(0, Math.floor(((options.now ?? Date.now()) - latest.lastSeenAt) / 1000));
  if (age > 60) return { line: `Native ok | Last page observation ${age}s ago`, action: "Page observation is stale; Chrome may throttle/freeze the background tab.", warning: true };
  if (!latest.page!.threadId) return { line: `Page observed ${age}s ago | No conversation`, action: "Select a loaded conversation; health does not guarantee a successful send.", warning: false };
  const editor = latest.page!.editorWritable ? "editor observed" : latest.page!.editorAvailable ? "editor read-only" : "editor absent";
  return { line: `Native ok | Page ${age}s ago (${latest.page!.visibility}) | ${editor}`, action: latest.page!.editorWritable ? "" : "Inspect the conversation/editor; no automatic recovery or send is performed.", warning: !latest.page!.editorWritable };
}
