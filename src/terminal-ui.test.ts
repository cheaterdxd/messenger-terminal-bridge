import { afterEach, expect, test } from "bun:test";
import { PassThrough, Writable } from "node:stream";
import { TerminalUI, inputViewport, safeText, wrapText } from "./terminal-ui.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function setup(plain = false, tty = true) {
  const chunks: string[] = [];
  const input = Object.assign(new PassThrough(), { isTTY: tty, setRawMode: (_enabled: boolean) => input });
  const output = Object.assign(new Writable({ write(chunk, _encoding, callback) { chunks.push(String(chunk)); callback(); } }), {
    isTTY: tty, columns: 70, rows: 16,
  });
  const ui = new TerminalUI({ input, output, error: output, plain });
  cleanup.push(() => { ui.readline.close(); input.destroy(); output.destroy(); });
  ui.readline.prompt();
  return { ui, input, output, chunks };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("wraps Vietnamese, wide characters and emoji without splitting graphemes", () => {
  const lines = wrapText("chào 👨‍👩‍👧‍👦 中\nnext", 8);
  expect(lines.every(line => Bun.stringWidth(line) <= 8)).toBe(true);
  expect(lines.join("")).toBe("chào 👨‍👩‍👧‍👦 中next");
});

test("removes terminal control codes from browser text", () => {
  expect(safeText("hello\x1b[2J\x1b]52;c;payload\x07world\x00")).toBe("helloworld");
});

test("horizontally scrolls long input and keeps its cursor on screen", () => {
  const view = inputViewport("fbterm> ", "send Xin chào bạn 👋", 20, 15);
  expect(Bun.stringWidth(view.text)).toBe(15);
  expect(view.text.startsWith("‹")).toBe(true);
  expect(view.cursorColumn).toBeGreaterThanOrEqual(0);
  expect(view.cursorColumn).toBeLessThan(15);
  const atStart = inputViewport("fbterm> ", "send Xin chào bạn 👋", 0, 15);
  expect(atStart.cursorColumn).toBe(8);
});

test("incoming messages leave partially typed input and cursor unchanged in the pinned row", async () => {
  const { ui, input, chunks } = setup();
  expect(ui.interactive).toBe(true);
  input.write("send xin chào");
  input.write("\x1b[D\x1b[D");
  await flush();
  const line = ui.readline.line;
  const cursor = ui.readline.cursor;
  ui.message("[Alice] Alice: a new message");
  ui.setNotifications({ conversations: 2, bellEnabled: true });
  ui.bell();
  ui.log("Browser: [trace] state changed");
  await flush();
  expect(ui.readline.line).toBe(line);
  expect(ui.readline.cursor).toBe(cursor);
  const frame = chunks.at(-1)!;
  expect(frame).toContain("a new message");
  expect(frame).toContain("Alerts: 2 chats · bell on");
  expect(chunks.filter(chunk => chunk === "\x07")).toHaveLength(1);
  expect(frame).toContain("fbterm> send xin chào");
  expect(frame).toContain("\x1b[15;1H");
  expect(frame).toEndWith(`\x1b[15;${cursor + 9}H\x1b[?25h`);
});

test("confirmation remains active and keeps its partially entered answer during new messages", async () => {
  const { ui, input, chunks } = setup();
  let answer: string | undefined;
  ui.readline.question("Send to Alice? [y/N] ", value => { answer = value; ui.readline.prompt(); });
  input.write("y");
  ui.message("[Alice] Alice: incoming during confirmation");
  ui.setNotifications({ conversations: 1, bellEnabled: true });
  ui.bell();
  await flush();
  expect(answer).toBeUndefined();
  expect(ui.readline.line).toBe("y");
  expect(chunks.at(-1)).toContain("Confirm: Send to Alice? [y/N]");
  expect(chunks.at(-1)).toContain("answer> y");
  expect(chunks.at(-1)).toContain("Alerts: 1 chat · bell on");
  expect(chunks.filter(chunk => chunk === "\x07")).toHaveLength(1);
  input.write("\r");
  await flush();
  expect(answer).toBe("y");
  expect(ui.readline.getPrompt()).toBe("fbterm> ");
});

test("health warnings occupy the existing strip and preserve confirmation and cursor", async () => {
  const { ui, input, chunks } = setup();
  ui.readline.question("Send to Synthetic recipient? [y/N] ", () => {});
  input.write("y");
  ui.setRuntimeHealth({ line: "Native ok | Content script differs", action: "Reload Messenger tab", warning: true });
  await flush();
  expect(ui.readline.line).toBe("y");
  expect(ui.readline.cursor).toBe(1);
  expect(chunks.at(-1)).toContain("Content script differs");
  expect(chunks.at(-1)).toContain("Confirm: Send to Synthetic recipient?");
  expect(chunks.at(-1)).toContain("\x1b[15;1H");
});

test("resizing reflows messages without discarding the input", async () => {
  const { ui, input, output, chunks } = setup();
  input.write("send em ới");
  ui.message("Long incoming message ".repeat(5));
  output.columns = 35;
  output.rows = 12;
  output.emit("resize");
  await flush();
  expect(ui.readline.line).toBe("send em ới");
  expect(chunks.at(-1)).toContain("\x1b[11;1H");
  expect(chunks.at(-1)).toContain("fbterm> send em ới");
});

test("PageUp/PageDown scroll history without becoming input or losing the current draft", async () => {
  const { ui, input, chunks } = setup();
  for (let index = 0; index < 40; index++) ui.log(`message ${index}`);
  input.write("send draft");
  input.write("\x1b[5~");
  await flush();
  expect(ui.readline.line).toBe("send draft");
  expect(chunks.at(-1)).toContain("History");
  ui.log("new arrival while scrolled");
  await flush();
  expect(chunks.at(-1)).toContain("1 new update(s)");
  for (let index = 0; index < 10; index++) input.write("\x1b[6~");
  await flush();
  expect(chunks.at(-1)).toContain("new arrival while scrolled");
  expect(ui.readline.line).toBe("send draft");
});

test("plain mode writes a normal transcript with no alternate-screen control codes", () => {
  const { ui, chunks } = setup(true);
  ui.message("[Alice] You: hello");
  expect(ui.interactive).toBe(false);
  expect(chunks.join("")).toContain("[Alice] You: hello\n");
  expect(chunks.join("")).not.toContain("\x1b");
});

test("notification badges survive following history, health warnings and a narrow terminal without clearing the draft", async () => {
  const { ui, input, output, chunks } = setup();
  input.write("send draft");
  ui.setNotifications({ conversations: 2, bellEnabled: false });
  ui.followLatest();
  ui.setRuntimeHealth({ line: "API reconnecting", action: "Wait for state", warning: true });
  output.columns = 35;
  output.rows = 10;
  output.emit("resize");
  await flush();
  expect(chunks.at(-1)).toContain("Alerts: 2 chats · bell off");
  expect(chunks.at(-1)).toContain("API reconnecting");
  expect(ui.readline.line).toBe("send draft");
  ui.setNotifications({ conversations: 0, bellEnabled: false });
  ui.bell();
  await flush();
  expect(chunks.at(-1)).toContain("Alerts: 0 chats · bell off");
  expect(chunks.join("")).not.toContain("\x07");
});

test("plain and redirected output never emit bells even when sound is enabled", () => {
  for (const [plain, tty] of [[true, true], [false, false]]) {
    const { ui, chunks } = setup(plain, tty);
    ui.setNotifications({ conversations: 1, bellEnabled: true });
    ui.bell();
    ui.message("Synthetic message\x07untrusted bell");
    expect(chunks.join("")).not.toContain("\x07");
    expect(chunks.join("")).not.toContain("\x1b");
    expect(chunks.join("")).toContain("Synthetic messageuntrusted bell");
  }
});

test("closing restores the terminal and cursor once", async () => {
  const { ui, chunks } = setup();
  await flush();
  ui.setNotifications({ conversations: 1, bellEnabled: true });
  ui.readline.close();
  ui.readline.close();
  ui.bell();
  expect(chunks.join("")).not.toContain("\x07");
  expect(chunks.filter(chunk => chunk.includes("\x1b[?1049l"))).toHaveLength(1);
  expect(chunks.at(-1)).toContain("\x1b[?25h");
});
