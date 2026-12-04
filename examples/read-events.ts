import { createServer, type Socket } from "node:net";
import { chmod, mkdir, rm } from "node:fs/promises";
import { getBridgePaths } from "../src/platform.ts";
import { JsonLineDecoder, isBridgeEvent, isRecord, type BridgeEvent } from "../src/shared.ts";

/** Legacy read-only alternative to the daemon's native-socket server. Prefer sdk-watch.ts. */
export async function createEventReader(options: {
  onEvent: (event: BridgeEvent) => void;
  onError?: (error: Error) => void;
  // Overrides are useful for isolated tests. Leave these unset for Chrome.
  stateDir?: string;
  socketPath?: string;
}) {
  const paths = getBridgePaths();
  const stateDir = options.stateDir || paths.stateDir;
  const socketPath = options.socketPath || paths.socketPath;
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (!paths.isWindows) await chmod(stateDir, 0o700);
  const clients = new Set<Socket>();
  let ownsEndpoint = false;
  let closing: Promise<void> | undefined;
  const report = (error: unknown) => options.onError?.(error instanceof Error ? error : new Error(String(error)));
  const server = createServer(socket => {
    clients.add(socket);
    const decoder = new JsonLineDecoder();
    socket.on("close", () => clients.delete(socket));
    socket.on("error", report);
    socket.on("data", chunk => {
      try {
        for (const value of decoder.push(chunk)) {
          if (isRecord(value) && value.type === "browser_event" && isBridgeEvent(value.event)) options.onEvent(value.event);
        }
      } catch (error) {
        report(error);
        socket.destroy();
      }
    });
    socket.write(`${JSON.stringify({ type: "terminal_connected" })}\n`);
    // Rescan only; this example never drafts, clicks, or sends a message.
    socket.write(`${JSON.stringify({ type: "terminal_command", command: { type: "refresh" } })}\n`);
  });
  const close = () => {
    closing ||= (async () => {
      for (const client of clients) client.destroy();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      if (ownsEndpoint && !paths.isWindows) await rm(socketPath, { force: true });
    })();
    return closing;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        ownsEndpoint = true;
        server.removeListener("error", reject);
        server.on("error", report);
        resolve();
      });
    });
    if (!paths.isWindows) await chmod(socketPath, 0o600);
  } catch (error) {
    await close();
    throw error;
  }
  return { socketPath, close };
}

if (import.meta.main) {
  try {
    const reader = await createEventReader({
      onEvent: event => { process.stdout.write(`${JSON.stringify(event)}\n`); },
      // Parse errors may contain payload excerpts: do not echo them publicly.
      onError: () => { console.error("[read-events] Connection/framing error. The affected connection was closed if its data was invalid."); },
    });
    console.error(`[read-events] Listening at ${reader.socketPath}. Stop the daemon before running this legacy example; use sdk-watch.ts for concurrent integrations. Reload Messenger for a fresh snapshot.`);
    const stop = () => { void reader.close().catch(() => { process.exitCode = 1; }); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.stdout.on("error", stop);
  } catch {
    console.error("[read-events] Could not start. Check that no daemon/legacy example owns the endpoint. On Linux, inspect a stale socket before removing it.");
    process.exitCode = 1;
  }
}
