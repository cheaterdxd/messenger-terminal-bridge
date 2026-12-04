import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Window, type HTMLElement } from "happy-dom";
import { RUNTIME_BUILD } from "./runtime-build.ts";

const source = readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function setup(messages = "", buttonLabel = "Send", timerDelay = (ms: number) => ms) {
  const window = new Window({ url: "https://www.facebook.com/messages/t/123" });
  const document = window.document;
  document.body.innerHTML = `
    <nav role="navigation"><a href="/messages/t/123"><span dir="auto">Alice</span><span dir="auto">Bản nháp: hihi · 39 phút</span></a></nav>
    <main role="main"><section id="conversation">${messages}
      <div contenteditable="true" role="textbox"></div>
      <button aria-label="${buttonLabel}"><svg><path></path></svg></button>
    </section></main>`;
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20 }) as any;
  window.SVGElement.prototype.getBoundingClientRect = () => ({ width: 10, height: 10 }) as any;
  const events: any[] = [];
  let onCommand: (command: any) => void = () => {};
  const timers = new Set<ReturnType<typeof setTimeout>>();
  runInNewContext(source, {
    window, document, URL, __FBTERM_BUILD__: RUNTIME_BUILD, location: window.location, Element: window.Element,
    HTMLTextAreaElement: window.HTMLTextAreaElement, InputEvent: window.InputEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    MutationObserver: class { observe() {} },
    chrome: { runtime: { id: "test", sendMessage: (event: any, callback: () => void) => { events.push(event); callback(); },
      onMessage: { addListener: (listener: typeof onCommand) => { onCommand = listener; } } } },
    setInterval: () => 0,
    setTimeout: (callback: () => void, ms: number) => {
      const timer = setTimeout(callback, timerDelay(ms));
      timers.add(timer);
      return timer;
    }, clearTimeout, console,
  });
  // The test adapter only needs to emulate insertion into a contenteditable.
  (document as any).execCommand = (_command: string, _ui: boolean, text: string) => {
    const editable = document.activeElement!;
    editable.textContent = text;
    // execCommand itself emits input in Chrome; simulate that native event.
    editable.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  };
  cleanup.push(() => { for (const timer of timers) clearTimeout(timer); void window.happyDOM.close(); });
  const button = document.querySelector("button")!;
  const composer = document.querySelector('[role="textbox"]')!;
  const command = (value: any) => onCommand(value);
  const pick = () => command({ type: "pick_send_button", threadId: "123" });
  const send = (text = "hello") => command({ type: "send_message", threadId: "123", requestId: "r1", text });
  const lastResult = () => events.filter(event => event.type === "send_result").at(-1);
  return { window, document, events, button, composer, command, pick, send, lastResult };
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 2_500;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Content script test timed out");
    await Bun.sleep(20);
  }
}

test("content health reports the captured build and non-focusing editor observation, without payloads", () => {
  const app = setup('<div data-message-id="m1" aria-roledescription="message" aria-label="At 2:00 PM, You: PRIVATE_SYNTHETIC_PAYLOAD"></div>');
  const first = app.events.find(event => event.type === "page_snapshot");
  expect(first.bridgeBuild).toEqual(RUNTIME_BUILD);
  expect(first.pageHealth.editorAvailable).toBe(true);
  expect(first.pageHealth.editorWritable).toBe(true);
  expect(JSON.stringify(first.pageHealth)).not.toContain("PRIVATE_SYNTHETIC_PAYLOAD");
  expect(JSON.stringify(first.pageHealth)).not.toContain("Alice");
  const activeBefore = app.document.activeElement;
  app.composer.setAttribute("aria-readonly", "true");
  app.command({ type: "refresh" });
  expect(app.events.filter(event => event.type === "page_snapshot").at(-1).pageHealth.editorWritable).toBe(false);
  expect(app.document.activeElement).toBe(activeBefore);
});

test("sidebar title excludes draft and timestamp; bubbles exclude sender metadata", () => {
  const app = setup('<div role="row" data-message-id="m1" aria-label="Bạn đã gửi"><span>Bạn đã gửi</span><div dir="auto">hello</div></div>');
  const snapshot = app.events.find(event => event.type === "page_snapshot");
  expect(snapshot.threads[0].title).toBe("Alice");
  expect(snapshot.messages[0].text).toBe("hello");
  expect(snapshot.messages[0].sender).toBe("You");
});

test("reads sender and content from Messenger's Vietnamese semantic message label", () => {
  const app = setup('<div aria-roledescription="tin nhắn" aria-label="Lúc 14:12, Bạn: Tin nhắn thử nghiệm" data-message-id="synthetic.message.1" data-scope="messages_table"><div dir="auto">duplicated visible text</div><span dir="auto">Đã gửi 2 phút trước</span></div>');
  const snapshot = app.events.find(event => event.type === "page_snapshot");
  expect(snapshot.messages).toHaveLength(1);
  expect(snapshot.messages[0].sender).toBe("You");
  expect(snapshot.messages[0].text).toBe("Tin nhắn thử nghiệm");
  expect(snapshot.messages[0].timestamp).toBe("14:12");
});

test("reads named peers and preserves message colons/status-like words without guessing from status widgets", () => {
  const app = setup('<div aria-roledescription="tin nhắn" aria-label="Lúc 16:52, Người thử nghiệm: Ghi chú: Đã gửi" data-message-id="peer-1"><div role="status">Đã gửi</div></div>');
  const message = app.events.find(event => event.type === "page_snapshot").messages[0];
  expect(message.sender).toBe("Người thử nghiệm");
  expect(message.text).toBe("Ghi chú: Đã gửi");
});

test("supports semantic messages without IDs, English labels and exact author matching", () => {
  const app = setup('<div aria-roledescription="message" aria-label="At 2:12 PM, You: hello"></div><div aria-roledescription="tin nhắn" aria-label="Lúc 14:13, Bạn bè: chào"></div>');
  const messages = app.events.find(event => event.type === "page_snapshot").messages;
  expect(messages).toHaveLength(2);
  expect(messages[0].sender).toBe("You");
  expect(messages[0].text).toBe("hello");
  expect(messages[1].sender).toBe("Bạn bè");
});

test("reads a semantic envelope inside an ID wrapper only once", () => {
  const app = setup('<div role="row" data-message-id="outer"><div aria-roledescription="tin nhắn" aria-label="Lúc 14:12, Bạn: hello" data-message-id="inner"><div dir="auto">hello</div></div></div>');
  const messages = app.events.find(event => event.type === "page_snapshot").messages;
  expect(messages).toHaveLength(1);
  expect(messages[0].sender).toBe("You");
  expect(messages[0].text).toBe("hello");
});

test("a click that has side effects then throws remains unknown and is never repeated", async () => {
  const app = setup();
  let clicks = 0;
  app.button.click = () => {
    clicks++;
    app.composer.textContent = "";
    throw new Error("Synthetic exception after a DOM action");
  };
  app.send();
  await waitFor(() => Boolean(app.lastResult()));
  expect(app.lastResult().status).toBe("unknown");
  expect(clicks).toBe(1);
  expect(app.composer.textContent).toBe("");
});

test("confirms a new outgoing message using the semantic Bạn label", async () => {
  const app = setup();
  app.button.addEventListener("click", () => {
    app.composer.textContent = "";
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div aria-roledescription="tin nhắn" aria-label="Lúc 17:01, Bạn: hello" data-message-id="semantic-new"><div dir="auto">hello</div><span dir="auto">Đã gửi 2 phút trước</span></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("confirmed");
});

test("keeps one logical identity when the same message node changes from a temporary to a final ID", () => {
  const app = setup('<div aria-roledescription="tin nhắn" aria-label="Lúc 17:01, Bạn: hic" data-message-id="temporary-1"></div>');
  const before = app.events.find(event => event.type === "page_snapshot").messages[0];
  app.document.querySelector('[data-message-id]')!.setAttribute("data-message-id", "server-1");
  app.command({ type: "refresh" });
  const after = app.events.filter(event => event.type === "page_snapshot").at(-1).messages[0];
  expect(after.id).toBe(before.id);
});

test("waits for first-focus editor initialization before its one insertion", async () => {
  const app = setup();
  app.composer.innerHTML = "<p><br></p>";
  app.composer.addEventListener("focus", () => {
    // Model Lexical initializing on the first focus and resetting its scaffold.
    setTimeout(() => { app.composer.innerHTML = "<p><br></p>"; }, 20);
  }, { once: true });
  let edits = 0;
  const original = (app.document as any).execCommand;
  (app.document as any).execCommand = (...args: any[]) => { edits++; return original(...args); };
  app.command({ type: "draft_message", threadId: "123", text: "hic hic" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready") || event.message?.startsWith("Draft failed")));
  expect(app.events.at(-1).message).toStartWith("Draft ready");
  expect(app.composer.textContent).toBe("hic hic");
  expect(edits).toBe(1);
});

test("keeps a tracked outgoing echo's identity across a full remount, but preserves a second identical message", async () => {
  const app = setup();
  app.command({ type: "set_trace", enabled: true, threadId: "123" });
  app.button.addEventListener("click", () => {
    app.composer.textContent = "";
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div aria-roledescription="tin nhắn" aria-label="Lúc 17:01, Bạn: hello" data-message-id="temporary-1"></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  app.command({ type: "refresh" });
  const originalId = app.events.filter(event => event.type === "page_snapshot").at(-1).messages[0].id;
  const replacement = app.document.querySelector('[data-message-id]')!.cloneNode(true) as HTMLElement;
  replacement.setAttribute("data-message-id", "server-1");
  app.document.querySelector('[data-message-id]')!.replaceWith(replacement);
  app.command({ type: "refresh" });
  const afterRemount = app.events.filter(event => event.type === "page_snapshot").at(-1).messages;
  expect(afterRemount).toHaveLength(1);
  expect(afterRemount[0].id).toBe(originalId);
  expect(app.events.some(event => event.message?.includes('"reason":"outgoing-echo-remounted"'))).toBe(true);
  const second = replacement.cloneNode(true) as HTMLElement;
  second.setAttribute("data-message-id", "a-real-second-message");
  replacement.after(second);
  app.command({ type: "refresh" });
  const afterSecond = app.events.filter(event => event.type === "page_snapshot").at(-1).messages;
  expect(afterSecond).toHaveLength(2);
  expect(afterSecond[0].id).not.toBe(afterSecond[1].id);
});

test("trace emits editor state and identity changes without message contents", async () => {
  const app = setup();
  app.command({ type: "set_trace", enabled: true, threadId: "123" });
  app.command({ type: "draft_message", threadId: "123", text: "private-message-sentinel" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready")));
  const traces = app.events.filter(event => event.message?.startsWith("[trace]"));
  expect(traces.some(event => event.message.includes('"stage":"compose.focus"'))).toBe(true);
  expect(traces.some(event => event.message.includes('"stage":"compose.input"'))).toBe(true);
  expect(traces.some(event => event.message.includes('"stage":"compose.verify"'))).toBe(true);
  expect(traces.every(event => !event.message.includes("private-message-sentinel"))).toBe(true);
  app.command({ type: "set_trace", enabled: false, threadId: "123" });
  const count = app.events.filter(event => event.message?.startsWith("[trace]")).length;
  app.command({ type: "refresh" });
  expect(app.events.filter(event => event.message?.startsWith("[trace]"))).toHaveLength(count);
});

test("does not insert if the user changes the draft during focus stabilization", async () => {
  const app = setup();
  app.composer.addEventListener("focus", () => {
    setTimeout(() => { app.composer.textContent = "keep my draft"; }, 20);
  }, { once: true });
  let edits = 0;
  (app.document as any).execCommand = () => { edits++; return true; };
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("failed");
  expect(app.composer.textContent).toBe("keep my draft");
  expect(edits).toBe(0);
});

test("successive sends work when a background tab cannot retain activeElement focus", async () => {
  const app = setup();
  let focusCalls = 0;
  let edits = 0;
  let clicks = 0;
  // Model Chrome leaving activeElement on body while the tab is in the
  // background. The browser editing operation still has an explicit range.
  (app.composer as any).focus = () => { focusCalls++; };
  (app.document as any).execCommand = (_command: string, _ui: boolean, text: string) => {
    edits++;
    const range = app.window.getSelection()!.getRangeAt(0);
    expect(range.startContainer === app.composer || app.composer.contains(range.startContainer)).toBe(true);
    app.composer.textContent = text;
    app.composer.dispatchEvent(new app.window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  };
  app.button.addEventListener("click", () => {
    clicks++;
    const text = app.composer.textContent;
    app.composer.innerHTML = "<p><br></p>";
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", `<div aria-roledescription="tin nhắn" aria-label="Lúc 17:01, Bạn: ${text}" data-message-id="sent-${clicks}"></div>`);
  });
  for (const text of ["first message", "second message"]) {
    const before = app.events.filter(event => event.type === "send_result").length;
    app.send(text);
    await waitFor(() => app.events.filter(event => event.type === "send_result").length > before);
    expect(app.lastResult().status).toBe("confirmed");
    expect(app.document.activeElement).not.toBe(app.composer);
  }
  expect(edits).toBe(2);
  expect(clicks).toBe(2);
  expect(focusCalls).toBe(2);
});

test("background timer throttling does not falsely report a changing composer", async () => {
  const app = setup("", "Send", ms => ms <= 150 ? 800 : ms);
  let edits = 0;
  const original = (app.document as any).execCommand;
  (app.document as any).execCommand = (...args: any[]) => { edits++; return original(...args); };
  app.button.addEventListener("click", () => {
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("confirmed");
  expect(edits).toBe(1);
}, 5_000);

test("replacing an empty paragraph during preparation does not require node identity to stay fixed", async () => {
  const app = setup();
  app.composer.innerHTML = "<p><br></p>";
  const redraw = setInterval(() => {
    const paragraph = app.composer.querySelector("p");
    if (paragraph) paragraph.replaceWith(paragraph.cloneNode(true));
  }, 30);
  cleanup.push(() => clearInterval(redraw));
  let edits = 0;
  const original = (app.document as any).execCommand;
  (app.document as any).execCommand = (...args: any[]) => { edits++; return original(...args); };
  app.command({ type: "draft_message", threadId: "123", text: "hello" });
  await waitFor(() => app.events.some(event => /^Draft (ready|failed)/.test(event.message || "")));
  expect(app.events.at(-1).message).toStartWith("Draft ready");
  expect(edits).toBe(1);
});

test("reads one payload and excludes delivery status and mirrored nodes sharing a message ID", () => {
  const row = '<div role="row" data-message-id="m1"><div data-testid="message-text" dir="auto">lô bro</div><div data-testid="message-status" role="status" dir="auto">Đã gửi</div></div>';
  const app = setup(row + row);
  const snapshot = app.events.find(event => event.type === "page_snapshot");
  expect(snapshot.messages).toHaveLength(1);
  expect(snapshot.messages[0].text).toBe("lô bro");
  expect(snapshot.messages[0].sender).toBe("You");
});

test("a late delivery label updates direction without changing fallback identity", () => {
  const app = setup('<div role="row"><div dir="auto">lô bro</div></div>');
  const initial = app.events.find(event => event.type === "page_snapshot").messages[0];
  app.document.querySelector('[role="row"]')!.insertAdjacentHTML("beforeend", '<span role="status" dir="auto">Đã gửi</span>');
  app.command({ type: "refresh" });
  const updated = app.events.filter(event => event.type === "page_snapshot").at(-1).messages[0];
  expect(updated.id).toBe(initial.id);
  expect(updated.text).toBe("lô bro");
  expect(updated.sender).toBe("You");
  expect(app.events.filter(event => event.type === "new_message")).toHaveLength(0);
});

test("preserves literal delivery-status words inside an explicit message payload", () => {
  const app = setup('<div role="row"><div data-testid="message-text"><div dir="auto">hello</div><div dir="auto">Đã gửi</div></div></div>');
  const snapshot = app.events.find(event => event.type === "page_snapshot");
  expect(snapshot.messages[0].text).toBe("hello\nĐã gửi");
  expect(snapshot.messages[0].sender).toBe("Other");
});

test("preserves identical messages and fallback IDs when unrelated rows are inserted", () => {
  const app = setup('<div role="row"><div dir="auto">same</div></div><div role="row"><div dir="auto">same</div></div>');
  const first = app.events.find(event => event.type === "page_snapshot").messages;
  expect(first).toHaveLength(2);
  expect(first[0].id).not.toBe(first[1].id);
  app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row"><div dir="auto">older</div></div>');
  app.command({ type: "refresh" });
  const second = app.events.filter(event => event.type === "page_snapshot").at(-1).messages;
  expect(second.filter((message: any) => message.text === "same").map((message: any) => message.id)).toEqual(first.map((message: any) => message.id));
});

test("manual picking intercepts nested SVG clicks without submitting", () => {
  const app = setup("", "Unrecognized label");
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  app.pick();
  const click = new app.window.MouseEvent("click", { bubbles: true, cancelable: true });
  app.document.querySelector("path")!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(clicks).toBe(0);
  expect(app.events.at(-1).message).toContain("Send button selected");
});

test("a manually selected button sends only after a send command", async () => {
  const app = setup("", "Unrecognized label");
  let clicks = 0;
  app.button.addEventListener("click", () => {
    clicks++;
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.pick();
  app.button.click();
  expect(clicks).toBe(0);
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(1);
  expect(app.lastResult().status).toBe("confirmed");
});

test("automatically clicks Messenger's Vietnamese div[role=button] Send control without picking", async () => {
  const app = setup();
  const wrapper = app.document.createElement("span");
  wrapper.innerHTML = '<div role="button" tabindex="0" aria-label="Nhấn Enter để gửi" class="generated-classes"><svg viewBox="0 0 24 24"><title>Nhấn Enter để gửi</title><path d="M16.6915026,12.4744748 L3.50612381,13.2599618 Z" fill="var(--chat-composer-button-color)"></path></svg><div role="none" data-visualcompletion="ignore"></div></div>';
  app.button.replaceWith(wrapper);
  let clicks = 0;
  wrapper.querySelector('[role="button"]')!.addEventListener("click", () => {
    clicks++;
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(1);
  expect(app.lastResult().status).toBe("confirmed");
});

test("uses the SVG title when the Send icon has no aria-label", async () => {
  const app = setup();
  app.button.removeAttribute("aria-label");
  app.button.querySelector("svg")!.insertAdjacentHTML("afterbegin", "<title>Nhấn Enter để gửi</title>");
  let clicks = 0;
  app.button.addEventListener("click", () => {
    clicks++;
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(1);
  expect(app.lastResult().status).toBe("confirmed");
});

test("confirms an outgoing bubble by its separate delivery indicator", async () => {
  const app = setup();
  app.button.addEventListener("click", () => {
    app.composer.textContent = "";
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new"><div data-testid="message-text" dir="auto">hello</div><span role="status" dir="auto">Đã gửi</span></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("confirmed");
});

test("reports observed, not unknown, when new matching text appears and the composer clears without direction metadata", async () => {
  const app = setup();
  app.button.addEventListener("click", () => {
    app.composer.textContent = "";
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("observed");
});

test("an old bubble acquiring a You label does not confirm a new send", async () => {
  const app = setup('<div role="row"><div dir="auto">hello</div></div>');
  let clicked = false;
  app.button.addEventListener("click", () => {
    clicked = true;
    app.document.querySelector('[role="row"]')!.setAttribute("aria-label", "You sent");
    app.composer.textContent = "";
  });
  app.send();
  await waitFor(() => clicked);
  expect(app.lastResult()).toBeUndefined();
  app.window.history.pushState({}, "", "/messages/t/999");
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("unknown");
});

test("Escape cancels selection and restores normal click behavior", () => {
  const app = setup();
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  app.pick();
  app.window.dispatchEvent(new app.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  app.button.click();
  expect(clicks).toBe(1);
  expect(app.events.at(-1).message).toContain("cancelled");
});

test("a changed manual button fails safely rather than falling back to another button", async () => {
  const app = setup();
  app.pick();
  app.button.click();
  const replacement = app.button.cloneNode(true) as HTMLElement;
  replacement.setAttribute("aria-label", "Different action");
  app.button.replaceWith(replacement);
  let clicks = 0;
  replacement.addEventListener("click", () => clicks++);
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(0);
  expect(app.lastResult().status).toBe("failed");
  expect(app.lastResult().error).toContain("pick-send again");
});

test("rematches a selected SVG icon after replacement even when its label and classes change", async () => {
  const app = setup("", "Old label");
  app.document.querySelector("path")!.setAttribute("d", "M0 0 L20 10 L0 20 Z");
  app.pick();
  app.button.click();
  const replacement = app.button.cloneNode(true) as HTMLElement;
  replacement.setAttribute("aria-label", "New label");
  replacement.setAttribute("class", "new-generated-class");
  app.button.replaceWith(replacement);
  let clicks = 0;
  replacement.addEventListener("click", () => {
    clicks++;
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(1);
  expect(app.lastResult().status).toBe("confirmed");
});

test("does not click when multiple buttons match the selected icon", async () => {
  const app = setup();
  app.document.querySelector("path")!.setAttribute("d", "M0 0 L20 10 L0 20 Z");
  app.pick();
  app.button.click();
  const duplicate = app.button.cloneNode(true);
  app.button.after(duplicate);
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  duplicate.addEventListener("click", () => clicks++);
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(0);
  expect(app.lastResult().status).toBe("failed");
  expect(app.lastResult().error).toContain("Multiple buttons match");
});

test("ignores identical icons outside the selected composer's local scope", async () => {
  const app = setup();
  app.document.querySelector("path")!.setAttribute("d", "M0 0 L20 10 L0 20 Z");
  app.pick();
  app.button.click();
  const unrelated = app.button.cloneNode(true);
  app.document.querySelector("main")!.append(unrelated);
  let unrelatedClicks = 0;
  unrelated.addEventListener("click", () => unrelatedClicks++);
  app.button.addEventListener("click", () => {
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(unrelatedClicks).toBe(0);
  expect(app.lastResult().status).toBe("confirmed");
});

test("waits for a selected replacement to become enabled and clicks only once", async () => {
  const app = setup();
  app.pick();
  app.button.click();
  const replacement = app.button.cloneNode(true) as HTMLElement;
  replacement.setAttribute("disabled", "");
  app.button.replaceWith(replacement);
  let clicks = 0;
  replacement.addEventListener("click", () => {
    clicks++;
    app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  });
  app.send();
  await Bun.sleep(350);
  expect(clicks).toBe(0);
  replacement.removeAttribute("disabled");
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(1);
  expect(app.lastResult().status).toBe("confirmed");
});

test("does not overwrite an existing Messenger draft", async () => {
  const app = setup();
  app.composer.textContent = "my unfinished draft";
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(clicks).toBe(0);
  expect(app.composer.textContent).toBe("my unfinished draft");
  expect(app.lastResult().error).toContain("draft was not overwritten");
});

test("selection cannot be completed after switching conversations", () => {
  const app = setup();
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  app.pick();
  app.window.history.pushState({}, "", "/messages/t/999");
  app.button.click();
  expect(clicks).toBe(0);
  expect(app.events.at(-1).message).toContain("conversation changed");
});

test("an old matching outgoing message does not confirm a new send", async () => {
  const app = setup('<div role="row" data-message-id="old" aria-label="You sent"><div dir="auto">hello</div></div>');
  let clicked = false;
  app.button.addEventListener("click", () => { clicked = true; });
  app.send();
  await waitFor(() => clicked);
  expect(app.lastResult()).toBeUndefined();
  app.document.querySelector("#conversation")!.insertAdjacentHTML("afterbegin", '<div role="row" data-message-id="new" aria-label="You sent"><div dir="auto">hello</div></div>');
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("confirmed");
});

test("draft uses a single native edit and does not replay input into a controlled editor", async () => {
  const app = setup();
  let editorState = "";
  let inputEvents = 0;
  let clicks = 0;
  app.composer.addEventListener("input", (event: any) => {
    inputEvents++;
    editorState = event.data === null ? "" : editorState + event.data;
    app.composer.textContent = editorState;
  });
  app.button.addEventListener("click", () => clicks++);
  app.command({ type: "draft_message", threadId: "123", text: "hello" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready")));
  expect(editorState).toBe("hello");
  expect(inputEvents).toBe(1);
  expect(clicks).toBe(0);
  // Retrying the same text must skip insertion, not append another copy.
  app.events.length = 0;
  app.command({ type: "draft_message", threadId: "123", text: "hello" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready")));
  expect(editorState).toBe("hello");
  expect(inputEvents).toBe(1);
  expect(clicks).toBe(0);
});

test("inserts inside Lexical's paragraph without selecting or replacing its scaffold", async () => {
  const app = setup();
  app.composer.innerHTML = '<p dir="auto"><br></p>';
  const originalParagraph = app.composer.querySelector("p")!;
  let edits = 0;
  (app.document as any).execCommand = (_command: string, _ui: boolean, text: string) => {
    edits++;
    const range = app.window.getSelection()!.getRangeAt(0);
    // Model an editor that rejects top-level text replacing its paragraph.
    // This specifically fails with selectNodeContents(composer).
    expect(range.collapsed).toBe(true);
    expect(range.startContainer).toBe(originalParagraph);
    originalParagraph.innerHTML = "";
    const span = app.document.createElement("span");
    span.setAttribute("data-lexical-text", "true");
    span.textContent = text;
    originalParagraph.append(span);
    app.composer.dispatchEvent(new app.window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  };
  app.command({ type: "draft_message", threadId: "123", text: "em ới" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready")));
  expect(edits).toBe(1);
  expect(app.composer.querySelector("p")).toBe(originalParagraph);
  expect(app.composer.textContent).toBe("em ới");
});

test("verifies the live composer if the editor replaces its node after input", async () => {
  const app = setup();
  app.composer.addEventListener("input", () => {
    const replacement = app.composer.cloneNode(true);
    app.composer.replaceWith(replacement);
    app.composer.textContent = "";
  });
  app.command({ type: "draft_message", threadId: "123", text: "hello" });
  await waitFor(() => app.events.some(event => event.message?.startsWith("Draft ready")));
  expect(app.document.querySelector('[role="textbox"]')!.textContent).toBe("hello");
});

test("a failed native insert does not trigger fallback edits or a send click", async () => {
  const app = setup();
  let clicks = 0;
  app.button.addEventListener("click", () => clicks++);
  (app.document as any).execCommand = () => false;
  app.send();
  await waitFor(() => !!app.lastResult());
  expect(app.lastResult().status).toBe("failed");
  expect(app.lastResult().error).toContain("No send was attempted");
  expect(clicks).toBe(0);
  expect(app.composer.textContent).toBe("");
});

test("cannot send while picking or select a button for another conversation", () => {
  const app = setup();
  app.command({ type: "pick_send_button", threadId: "999" });
  expect(app.events.at(-1).message).toContain("Open the requested conversation");
  app.pick();
  app.send();
  expect(app.lastResult().status).toBe("failed");
  expect(app.lastResult().error).toContain("selection is in progress");
});
