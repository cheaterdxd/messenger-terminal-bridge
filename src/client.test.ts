import { expect, test, spyOn } from "bun:test";
import { BridgeClient } from "./client.ts";

test("malformed HTTP JSON does not expose response payload through SDK errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"PRIVATE_SYNTHETIC_SENTINEL": invalid}')) as unknown as typeof fetch;
  try {
    const client = new BridgeClient({ url: "http://127.0.0.1:12345", token: "a".repeat(64) });
    await expect(client.health()).rejects.toThrow("Invalid bridge JSON response; payload omitted.");
  } finally { globalThis.fetch = original; }
});

test("ordinary SDK requests retain their deadline when a caller supplies a signal", async () => {
  const original = globalThis.fetch;
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort());
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return Response.json({ schema: 1 });
  }) as unknown as typeof fetch;
  try {
    const caller = new AbortController();
    const client = new BridgeClient({ url: "http://127.0.0.1:12345", token: "a".repeat(64) });
    await client.health({ signal: caller.signal });
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(signal?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
  } finally { globalThis.fetch = original; timeout.mockRestore(); }
});

test("SDK abort cancels a pending body read even when the transport ignores fetch's signal", async () => {
  const original = globalThis.fetch;
  let cancelled = 0;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { stream = controller; controller.enqueue(new TextEncoder().encode('data: {"version":1,"kind":"state","state":{}}\n\n')); },
    cancel() { cancelled++; },
  });
  globalThis.fetch = (async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } })) as unknown as typeof fetch;
  const stop = new AbortController();
  const client = new BridgeClient({ url: "http://127.0.0.1:12345", token: "a".repeat(64) });
  const events = client.events({ signal: stop.signal });
  try {
    expect((await events.next()).value.kind).toBe("state");
    const pending = events.next();
    stop.abort();
    const completed = await Promise.race([pending, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SDK body cancellation stalled")), 500))]);
    expect(completed.done).toBe(true);
    expect(cancelled).toBe(1);
  } finally {
    globalThis.fetch = original;
    try { stream.close(); } catch {}
    await events.return(undefined as any);
  }
});
