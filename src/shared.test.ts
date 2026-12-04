import { describe, expect, test } from "bun:test";
import { JsonLineDecoder, NativeFrameDecoder, encodeNativeFrame, isBridgeEvent, isBrowserCommand } from "./shared.ts";

describe("Chrome native messaging frames", () => {
  test("decodes a frame split across reads", () => {
    const frame = encodeNativeFrame({ type: "hello", text: "xin chào" });
    const decoder = new NativeFrameDecoder();
    expect(decoder.push(frame.subarray(0, 2))).toEqual([]);
    expect(decoder.push(frame.subarray(2))).toEqual([{ type: "hello", text: "xin chào" }]);
  });

  test("decodes multiple frames in one read", () => {
    const decoder = new NativeFrameDecoder();
    expect(decoder.push(Buffer.concat([encodeNativeFrame({ n: 1 }), encodeNativeFrame({ n: 2 })]))).toEqual([{ n: 1 }, { n: 2 }]);
  });

  test("rejects invalid and oversized outgoing frames", () => {
    expect(() => encodeNativeFrame("x".repeat(1024 * 1024))).toThrow();
    expect(() => new NativeFrameDecoder().push(Buffer.from([255, 255, 255, 255]))).toThrow();
  });
});

describe("local JSONL bridge", () => {
  test("parses complete records and retains a partial record", () => {
    const decoder = new JsonLineDecoder();
    expect(decoder.push(Buffer.from('{"a":1}\n{"b":'))).toEqual([{ a: 1 }]);
    expect(decoder.push(Buffer.from('2}\n'))).toEqual([{ b: 2 }]);
  });
  test("preserves UTF-8 characters split across reads", () => {
    const decoder = new JsonLineDecoder();
    const frame = Buffer.from('{"text":"chào"}\n');
    const split = frame.indexOf(Buffer.from("à")) + 1;
    expect(decoder.push(frame.subarray(0, split))).toEqual([]);
    expect(decoder.push(frame.subarray(split))).toEqual([{ text: "chào" }]);
  });
  test("rejects oversized complete JSONL records", () => {
    const decoder = new JsonLineDecoder();
    expect(() => decoder.push(Buffer.from(`${"x".repeat(8 * 1024 * 1024 + 1)}\n`))).toThrow();
  });
});

describe("terminal commands", () => {
  test("accepts only bounded browser commands", () => {
    expect(isBrowserCommand({ type: "refresh" })).toBe(true);
    expect(isBrowserCommand({ type: "open_thread", threadId: "t1" })).toBe(true);
    expect(isBrowserCommand({ type: "pick_send_button", threadId: "t1" })).toBe(true);
    expect(isBrowserCommand({ type: "pick_send_button", threadId: "" })).toBe(false);
    expect(isBrowserCommand({ type: "pick_send_button" })).toBe(false);
    expect(isBrowserCommand({ type: "set_trace", threadId: "t1", enabled: true })).toBe(true);
    expect(isBrowserCommand({ type: "set_trace", threadId: "t1", enabled: "true" })).toBe(false);
    expect(isBrowserCommand({ type: "set_trace", enabled: true })).toBe(false);
    expect(isBrowserCommand({ type: "draft_message", threadId: "t1", text: "hello" })).toBe(true);
    expect(isBrowserCommand({ type: "draft_message", threadId: "t1", text: "" })).toBe(false);
    expect(isBrowserCommand({ type: "draft_message", threadId: "t1", text: "x".repeat(10_001) })).toBe(false);
    expect(isBrowserCommand({ type: "send_message", threadId: "t1", requestId: "r1", text: "hello" })).toBe(true);
    expect(isBrowserCommand({ type: "send_message", threadId: "t1", requestId: "r1", text: "" })).toBe(false);
    expect(isBrowserCommand({ type: "send_message", threadId: "t1", requestId: "r1", text: "x".repeat(10_001) })).toBe(false);
  });
  test("accepts valid events and rejects malformed payloads", () => {
    const event = { type: "new_message", message: { id: "m1", threadId: "t1", sender: "Alex", text: "Hi", observedAt: 1 } };
    expect(isBridgeEvent(event)).toBe(true);
    expect(isBridgeEvent({ type: "send_result", requestId: "r1", threadId: "t1", status: "observed" })).toBe(true);
    expect(isBridgeEvent({ type: "send_result", requestId: "r1", threadId: "t1", status: "delivered" })).toBe(false);
    expect(isBridgeEvent({ type: "page_snapshot", threads: "not an array", messages: [] })).toBe(false);
  });
});
