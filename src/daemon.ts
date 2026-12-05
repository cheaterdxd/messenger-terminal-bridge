import { createServer, type Socket } from "node:net";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { getBridgePaths } from "./platform.ts";
import { JsonLineDecoder, isBridgeEvent, isBrowserCommand, isRecord, type BridgeEvent, type BrowserCommand, type ChatMessage, type ThreadSummary } from "./shared.ts";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { isIdentity, isBrowserHealth, isPageObservation, type RuntimeHealth, type RuntimeIdentity, type PageObservation } from "./runtime-health.ts";
import { API_VERSION, type ApiEvent, type Scope, type SendRecord } from "./api-types.ts";
import { loadOwner, secureDirectory, tokenHash, newToken, validScopes, writePrivate, type Principal } from "./daemon-config.ts";

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export async function startDaemon(options: { port?: number; stateDir?: string; socketPath?: string; publishDiscovery?: boolean; now?: () => number } = {}) {
  const now = options.now || Date.now;
  const paths = getBridgePaths();
  const stateDir = options.stateDir || paths.stateDir;
  const socketPath = options.socketPath || paths.socketPath;
  await secureDirectory(stateDir);
  const ownerToken = await loadOwner(stateDir);
  const owner: Principal = { id: "owner", name: "Local owner", scopes: ["read", "open", "draft", "send"], hash: tokenHash(ownerToken), admin: true };
  const tokens = new Map<string, Principal>();
  const tokensPath = join(stateDir, "clients.json");
  try {
    const saved = JSON.parse(await readFile(tokensPath, "utf8"));
    if (!Array.isArray(saved)) throw new Error("Invalid client configuration");
    for (const entry of saved) {
      if (!entry || typeof entry.id !== "string" || typeof entry.name !== "string" || !validScopes(entry.scopes) || !/^[a-f0-9]{64}$/.test(entry.hash)) throw new Error("Invalid client configuration");
      tokens.set(entry.id, { id: entry.id, name: entry.name, scopes: entry.scopes, hash: entry.hash });
    }
  } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  const clients = new Set<Socket>();
  const routes = new Map<Socket, Map<number | undefined, Set<string>>>();
  const cleanIdentity = (identity: RuntimeIdentity): RuntimeIdentity => ({ version: identity.version, buildId: identity.buildId, protocol: identity.protocol });
  const cleanPage = (page: PageObservation): PageObservation => ({ threadId: page.threadId, editorAvailable: page.editorAvailable, editorWritable: page.editorWritable, visibility: page.visibility });
  const peers = new Map<Socket, { id: string; identity?: RuntimeIdentity; runtime?: "source" | "binary"; worker?: RuntimeIdentity; workerSeen: number;
    pages: Map<number | undefined, { content?: RuntimeIdentity; page?: PageObservation; lastSeenAt: number }> }>();
  const threads = new Map<string, ThreadSummary>();
  const messages = new Map<string, ChatMessage>();
  const sends = new Map<string, SendRecord & { socket?: Socket; tabId?: number }>();
  const subscribers = new Set<{ principal: Principal; write: (event: ApiEvent) => void; close: () => void }>();
  let activeThreadId: string | undefined;
  let sequence = 0;
  let ownsSocket = false;
  let closing: Promise<void> | undefined;
  let http: ReturnType<typeof Bun.serve> | undefined;
  let tokenWrite = Promise.resolve();
  const persistTokens = () => (tokenWrite = tokenWrite.catch(() => {}).then(() => writePrivate(tokensPath, [...tokens.values()])));
  const publicSend = (send: SendRecord) => { const { socket, tabId, ...result } = send as any; return result as SendRecord; };
  const health = (): RuntimeHealth => ({ schema: 1, daemon: RUNTIME_BUILD,
    native: [...peers.values()].map(peer => ({ id: peer.id, identity: peer.identity, runtime: peer.runtime })),
    pages: [...peers.values()].flatMap<RuntimeHealth["pages"][number]>(peer => peer.pages.size
      ? [...peer.pages].map(([tabId, page]) => ({ connectionId: peer.id, tabId, worker: peer.worker, ...page }))
      : peer.worker ? [{ connectionId: peer.id, worker: peer.worker, lastSeenAt: peer.workerSeen }] : []),
  });
  const state = () => ({ connected: clients.size > 0, connections: clients.size, activeThreadId, threads: [...threads.values()], messages: [...messages.values()], health: health() });
  const emit = (payload: any) => {
    const event = { version: API_VERSION, sequence: ++sequence, ...payload } as ApiEvent;
    for (const subscriber of subscribers) if (payload.kind !== "approval" || subscriber.principal.admin) subscriber.write(event);
  };
  const updateMessage = (message: ChatMessage) => {
    const key = JSON.stringify([message.threadId, message.id]);
    messages.delete(key); messages.set(key, message);
    if (messages.size > 3000) messages.delete(messages.keys().next().value!);
  };
  const onBrowserEvent = (socket: Socket, event: BridgeEvent) => {
    const tabId = Number.isInteger((event as any).tabId) && (event as any).tabId >= 0 ? (event as any).tabId as number : undefined;
    const peer = peers.get(socket)!;
    if (event.type === "bridge_health" && isBrowserHealth(event)) {
      peer.worker = cleanIdentity(event.worker); peer.workerSeen = now();
      if (event.content || event.page) {
        if (!peer.pages.has(tabId) && peer.pages.size >= 32) return;
        peer.pages.set(tabId, { content: event.content ? cleanIdentity(event.content) : undefined, page: event.page ? cleanPage(event.page) : undefined, lastSeenAt: now() });
      }
      emit({ kind: "health", health: health() });
      return;
    }
    // Legacy workers can forward additive content metadata without emitting
    // bridge_health; report exactly what was observed, not an invented worker.
    if (isIdentity((event as any).bridgeBuild) && isPageObservation((event as any).pageHealth)
      && (peer.pages.has(tabId) || peer.pages.size < 32)) peer.pages.set(tabId, { content: cleanIdentity((event as any).bridgeBuild), page: cleanPage((event as any).pageHealth), lastSeenAt: now() });
    if (event.type === "notice" && Number.isInteger((event as any).closedTabId)) {
      routes.get(socket)?.delete((event as any).closedTabId); peer.pages.delete((event as any).closedTabId);
      emit({ kind: "health", health: health() });
    }
    if (event.type === "page_snapshot") {
      const tabs = routes.get(socket)!;
      if (!tabs.has(tabId) && tabs.size >= 32) return;
      tabs.set(tabId, new Set(event.threads.map(thread => thread.id).concat(event.activeThreadId ? [event.activeThreadId] : [])));
      for (const thread of event.threads) threads.set(thread.id, thread);
      while (threads.size > 200) threads.delete(threads.keys().next().value!);
      activeThreadId = event.activeThreadId;
      for (const message of event.messages) updateMessage(message);
    } else if (event.type === "new_message") updateMessage(event.message);
    else if (event.type === "send_result") {
      const send = sends.get(event.requestId);
      if (!send || send.status !== "dispatched" || send.socket !== socket || send.threadId !== event.threadId || (send.tabId !== undefined && send.tabId !== tabId)) return;
      send.status = event.status; send.error = event.error;
    }
    emit({ kind: "browser_event", event });
  };
  const selectRoute = (command: BrowserCommand) => {
    const candidates = [...clients].flatMap(socket => socket.destroyed ? [] : [...(routes.get(socket) || new Map()).entries()]
      .filter(([, ids]) => !("threadId" in command) || ids.has(command.threadId)).map(([tabId]) => ({ socket, tabId })));
    if (!candidates.length) throw new HttpError(503, "No connected browser tab owns this conversation. Reload Messenger or refresh its snapshot.");
    if (candidates.length !== 1) throw new HttpError(409, "Ambiguous browser route. Keep this conversation in one connected Messenger tab.");
    const selected = candidates[0];
    if (command.type !== "refresh" && command.type !== "set_trace") {
      const peer = peers.get(selected.socket)!;
      const identities = [peer.identity, peer.worker, peer.pages.get(selected.tabId)?.content];
      if (identities.some(identity => identity && identity.protocol !== RUNTIME_BUILD.protocol)) throw new HttpError(409, "Browser component protocol is incompatible. Update/reload the identified component; no command was dispatched.");
    }
    return selected;
  };
  const dispatch = (command: BrowserCommand, selected?: { socket: Socket; tabId?: number }) => {
    const { socket, tabId } = selected || selectRoute(command);
    if (socket.writableLength > 1024 * 1024) throw new HttpError(503, "Browser bridge is busy; command was not queued.");
    socket.write(JSON.stringify({ type: "terminal_command", command: { ...command, ...(tabId !== undefined ? { tabId } : {}) } }) + "\n");
  };
  const server = createServer(socket => {
    clients.add(socket); routes.set(socket, new Map());
    peers.set(socket, { id: randomUUID(), workerSeen: 0, pages: new Map() });
    const decoder = new JsonLineDecoder();
    socket.on("data", chunk => {
      try { for (const value of decoder.push(chunk)) {
        if (isRecord(value) && value.type === "native_hello" && isIdentity(value.identity)) {
          const peer = peers.get(socket)!; peer.identity = cleanIdentity(value.identity);
          peer.runtime = value.runtime === "source" || value.runtime === "binary" ? value.runtime : undefined;
          emit({ kind: "health", health: health() });
        } else if (isRecord(value) && value.type === "browser_event" && isBridgeEvent(value.event)) onBrowserEvent(socket, value.event);
      } }
      catch { socket.destroy(); }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clients.delete(socket); routes.delete(socket); peers.delete(socket);
      for (const send of sends.values()) if (send.socket === socket && send.status === "dispatched") {
        send.status = "unknown"; send.error = "Browser disconnected after dispatch; inspect Messenger before retrying.";
        emit({ kind: "browser_event", event: { type: "send_result", requestId: send.id, threadId: send.threadId, status: "unknown", error: send.error } });
      }
      emit({ kind: "state", state: state() });
    });
    socket.write(JSON.stringify({ type: "terminal_connected" }) + "\n");
    socket.write(JSON.stringify({ type: "terminal_command", command: { type: "refresh" } }) + "\n");
    emit({ kind: "state", state: state() });
  });
  const authenticate = (request: Request) => {
    const match = request.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/);
    if (!match) throw new HttpError(401, "Bearer token required");
    const hash = Buffer.from(tokenHash(match[1]), "hex");
    const principal = [owner, ...tokens.values()].find(principal => timingSafeEqual(hash, Buffer.from(principal.hash, "hex")));
    if (!principal) throw new HttpError(401, "Invalid or revoked token");
    return principal;
  };
  const requireScope = (principal: Principal, scope: Scope) => { if (!principal.scopes.includes(scope)) throw new HttpError(403, `Missing ${scope} capability`); };
  const admin = (principal: Principal) => { if (!principal.admin) throw new HttpError(403, "Local owner authorization required"); };
  const body = async (request: Request) => {
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new HttpError(415, "Use application/json");
    let value: unknown;
    try { value = await request.json(); } catch { throw new HttpError(400, "Invalid JSON"); }
    // Body upload is an async boundary: credentials may have been revoked while
    // the caller was streaming it. Do not dispatch using the earlier principal.
    authenticate(request);
    return value;
  };
  const lookupSend = (id: string, principal: Principal) => {
    const send = sends.get(id);
    if (!send || (!principal.admin && send.requestedBy !== principal.id)) throw new HttpError(404, "Send request not found");
    if (send.status === "pending" && now() >= send.expiresAt) send.status = "expired";
    return send;
  };
  const close = () => closing ||= (async () => {
    clearInterval(sweep);
    for (const subscriber of [...subscribers]) subscriber.close();
    for (const socket of clients) socket.destroy();
    http?.stop(true);
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    if (ownsSocket && !paths.isWindows) await rm(socketPath, { force: true });
    if (options.publishDiscovery !== false) {
      const path = join(stateDir, "daemon.json");
      try { const existing = JSON.parse(await readFile(path, "utf8")); if (existing.pid === process.pid && existing.url === http?.url.origin) await rm(path); } catch {}
    }
    await tokenWrite.catch(() => {});
  })();
  const sweep = setInterval(() => {
    for (const send of sends.values()) {
      if (send.status === "pending" && now() >= send.expiresAt) send.status = "expired";
      if (send.status === "dispatched" && now() >= send.expiresAt) {
        send.status = "unknown"; send.error = "Timed out after dispatch; do not automatically resend.";
        emit({ kind: "browser_event", event: { type: "send_result", requestId: send.id, threadId: send.threadId, status: "unknown", error: send.error } });
      }
    }
  }, 1000);
  sweep.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => { ownsSocket = true; server.removeListener("error", reject); server.on("error", () => {}); resolve(); });
    });
    if (!paths.isWindows) { const { chmod } = await import("node:fs/promises"); await chmod(socketPath, 0o600); }
    http = Bun.serve({ hostname: "127.0.0.1", port: options.port ?? 8765, maxRequestBodySize: 64 * 1024,
      async fetch(request, httpServer) {
        try {
          const url = new URL(request.url);
          if (request.headers.has("origin") || request.headers.get("host") !== http!.url.host) throw new HttpError(403, "Browser origins and non-loopback Host headers are not allowed");
          const principal = authenticate(request);
          const path = url.pathname;
          if (request.method === "GET" && path === "/v1/status") return json({ version: 1, connected: clients.size > 0, connections: clients.size, principal: { id: principal.id, scopes: principal.scopes, admin: !!principal.admin }, daemon: RUNTIME_BUILD });
          if (request.method === "GET" && path === "/v1/health") { requireScope(principal, "read"); return json(health()); }
          if (request.method === "GET" && path === "/v1/state") { requireScope(principal, "read"); return json(state()); }
          if (request.method === "GET" && path === "/v1/threads") { requireScope(principal, "read"); return json([...threads.values()]); }
          const messagePath = path.match(/^\/v1\/threads\/([^/]+)\/messages$/);
          if (request.method === "GET" && messagePath) { requireScope(principal, "read"); const id = decodeURIComponent(messagePath[1]); return json([...messages.values()].filter(message => message.threadId === id)); }
          if (request.method === "GET" && path === "/v1/events") {
            requireScope(principal, "read");
            if (subscribers.size >= 32) throw new HttpError(503, "Subscriber limit reached");
            // Bun's default HTTP idle limit is 10s, shorter than our 15s SSE
            // heartbeat. Streaming subscriptions are intentionally long-lived;
            // retain normal HTTP limits elsewhere and clean these on abort.
            httpServer.timeout(request, 0);
            let cleanup = () => {};
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                const encoder = new TextEncoder();
                const subscriber = { principal, close: () => cleanup(), write(event: ApiEvent) {
                  if ((controller.desiredSize ?? 0) <= 0) { cleanup(); return; }
                  try { controller.enqueue(encoder.encode(`event: bridge\ndata: ${JSON.stringify(event)}\n\n`)); } catch { cleanup(); }
                } };
                const heartbeat = setInterval(() => { try { if ((controller.desiredSize ?? 0) <= 0) cleanup(); else controller.enqueue(encoder.encode(": heartbeat\n\n")); } catch { cleanup(); } }, 15_000);
                heartbeat.unref();
                let done = false;
                cleanup = () => { if (done) return; done = true; clearInterval(heartbeat); subscribers.delete(subscriber); request.signal.removeEventListener("abort", cleanup); try { controller.close(); } catch {} };
                subscribers.add(subscriber); request.signal.addEventListener("abort", cleanup, { once: true });
                subscriber.write({ version: 1, sequence: ++sequence, kind: "state", state: state() });
                if (request.signal.aborted) cleanup();
              }, cancel() { cleanup(); },
            }, { highWaterMark: 64 });
            return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
          }
          if (request.method === "POST" && path === "/v1/commands") {
            const value = await body(request);
            if (!isBrowserCommand(value) || value.type === "send_message") throw new HttpError(400, "Invalid command; sends require /v1/sends and owner approval");
            // Strip transport metadata (notably tabId); callers cannot bypass
            // daemon routing by smuggling service-worker-only properties.
            const command: BrowserCommand = value.type === "refresh" ? { type: "refresh" }
              : value.type === "draft_message" ? { type: value.type, threadId: value.threadId, text: value.text }
              : value.type === "set_trace" ? { type: value.type, threadId: value.threadId, enabled: value.enabled }
              : { type: value.type, threadId: value.threadId };
            requireScope(principal, command.type === "draft_message" ? "draft" : "open");
            dispatch(command); return json({ accepted: true }, 202);
          }
          if (request.method === "POST" && path === "/v1/sends") {
            requireScope(principal, "send");
            const value = await body(request);
            if (!isRecord(value) || !isBrowserCommand({ ...value, type: "send_message", requestId: "validation" })) throw new HttpError(400, "Invalid threadId or text");
            if (sends.size >= 200) { const oldest = [...sends.values()].find(send => !["pending", "dispatched"].includes(send.status)); if (!oldest) throw new HttpError(429, "Approval queue full"); sends.delete(oldest.id); }
            const send: SendRecord = { id: randomUUID(), threadId: value.threadId as string, text: value.text as string, requestedBy: principal.id, status: "pending", createdAt: now(), expiresAt: now() + 120_000 };
            sends.set(send.id, send); emit({ kind: "approval", send }); return json(send, 202);
          }
          if (request.method === "GET" && path === "/v1/approvals") { admin(principal); return json([...sends.values()].map(send => lookupSend(send.id, principal)).filter(send => send.status === "pending").map(publicSend)); }
          const sendPath = path.match(/^\/v1\/sends\/([a-f0-9-]+)(\/approve)?$/);
          if (sendPath && request.method === "GET" && !sendPath[2]) return json(publicSend(lookupSend(sendPath[1], principal)));
          if (sendPath && request.method === "POST" && sendPath[2]) {
            admin(principal);
            const send = lookupSend(sendPath[1], principal);
            if (send.status !== "pending") throw new HttpError(409, "Request is expired or already processed; approval is single-use");
            const command: BrowserCommand = { type: "send_message", threadId: send.threadId, text: send.text, requestId: send.id };
            const route = selectRoute(command);
            if ([...sends.values()].some(other => other.status === "dispatched" && other.socket === route.socket && other.tabId === route.tabId)) throw new HttpError(409, "This browser tab has a send in flight; inspect its result before approving another request.");
            // Consume approval before dispatch, never retry a write/click.
            send.status = "dispatched"; send.socket = route.socket; send.tabId = route.tabId; send.expiresAt = now() + 20_000;
            try { dispatch(command, route); } catch { send.status = "unknown"; send.error = "Dispatch could not be verified; inspect Messenger."; }
            return json(publicSend(send), 202);
          }
          if (path === "/v1/tokens" && request.method === "POST") {
            admin(principal); const value = await body(request);
            if (!isRecord(value) || typeof value.name !== "string" || !value.name.trim() || value.name.length > 80 || !validScopes(value.scopes) || tokens.size >= 100) throw new HttpError(400, "Invalid name/scopes or token limit reached");
            const token = newToken(); const entry: Principal = { id: randomUUID(), name: value.name, scopes: [...new Set(value.scopes)], hash: tokenHash(token) };
            tokens.set(entry.id, entry); await persistTokens(); return json({ id: entry.id, token, scopes: entry.scopes }, 201);
          }
          if (path === "/v1/tokens" && request.method === "GET") { admin(principal); return json([...tokens.values()].map(({ hash, ...entry }) => entry)); }
          if (path.startsWith("/v1/tokens/") && request.method === "DELETE") {
            admin(principal); const id = path.slice("/v1/tokens/".length); tokens.delete(id);
            // Close live readers even if persisting the revocation later fails.
            for (const subscriber of [...subscribers]) if (subscriber.principal.id === id) subscriber.close();
            await persistTokens();
            return json({ revoked: true });
          }
          if (path === "/v1/shutdown" && request.method === "POST") { admin(principal); setTimeout(() => { void close(); }, 50); return json({ stopping: true }); }
          throw new HttpError(404, "Unknown versioned endpoint");
        } catch (error) { return json({ error: error instanceof HttpError ? error.message : "Internal bridge error" }, error instanceof HttpError ? error.status : 500); }
      },
    });
    if (options.publishDiscovery !== false) await writePrivate(join(stateDir, "daemon.json"), { version: 1, url: http.url.origin, token: ownerToken, pid: process.pid });
    return { url: http.url.origin, ownerToken, socketPath, close };
  } catch (error) { await close(); throw error; }
}

export async function runDaemon(port = 8765) {
  const daemon = await startDaemon({ port });
  console.error(`FBTerm daemon listening at ${daemon.url}; owner credentials remain in the private state directory.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void daemon.close(); });
}
if (import.meta.main) await runDaemon(Number(process.env.FBTERM_PORT || 8765));
