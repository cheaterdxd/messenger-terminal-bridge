import { createInterface, type Interface } from "node:readline";
import { Readable, Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import type { NotificationSummary } from "./terminal-notifications.ts";

const ESC = "\x1b[";
const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const colours = { info: "", self: `${ESC}36m`, peer: "", error: `${ESC}31m`, trace: `${ESC}90m` };
type Kind = keyof typeof colours;
type Output = Writable & { isTTY?: boolean; columns?: number; rows?: number };
type Input = Readable & { isTTY?: boolean; setRawMode?: (enabled: boolean) => unknown };
type Entry = { text: string; kind: Kind };

// Browser text is untrusted terminal output: don't let escape sequences move
// the cursor, clear the screen, or execute OSC clipboard/title commands.
export function safeText(text: string): string {
  return stripVTControlCharacters(text).replace(/\r/g, "").replace(/\t/g, "    ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

export function wrapText(text: string, width: number): string[] {
  width = Math.max(1, width);
  const lines: string[] = [];
  for (const line of safeText(text).split("\n")) {
    let current = "";
    let used = 0;
    for (const { segment } of segments.segment(line)) {
      const size = Bun.stringWidth(segment);
      if (size > width) continue;
      if (used + size > width) { lines.push(current); current = ""; used = 0; }
      current += segment;
      used += size;
    }
    lines.push(current);
  }
  return lines;
}

function fit(text: string, width: number): string {
  const line = wrapText(text, width)[0] || "";
  return line + " ".repeat(Math.max(0, width - Bun.stringWidth(line)));
}

export function inputViewport(prompt: string, line: string, cursor: number, width: number) {
  width = Math.max(2, width);
  const text = safeText(prompt + line).replace(/\n/g, " ");
  const before = safeText(prompt + line.slice(0, cursor)).replace(/\n/g, " ");
  const caret = Bun.stringWidth(before);
  const minimumStart = Math.max(0, caret - width + 2);
  let position = 0;
  let start = 0;
  let result = minimumStart ? "‹" : "";
  const prefixWidth = Bun.stringWidth(result);
  let used = prefixWidth;
  let started = minimumStart === 0;
  for (const { segment } of segments.segment(text)) {
    const size = Bun.stringWidth(segment);
    if (!started && position < minimumStart) {
      position += size;
      start = position;
      continue;
    }
    started = true;
    if (used + size > width) break;
    result += segment;
    used += size;
    position += size;
  }
  return { text: fit(result, width), cursorColumn: Math.max(0, Math.min(width - 1, prefixWidth + caret - start)) };
}

export class TerminalUI {
  readonly readline: Interface;
  readonly interactive: boolean;
  private readonly input: Input;
  private readonly output: Output;
  private readonly errorOutput: Writable;
  private virtualOutput?: Output;
  private entries: Entry[] = [];
  private cachedLines: string[] = [];
  private cachedWidth = 0;
  private dirty = true;
  private scheduled = false;
  private disposed = false;
  private scrollOffset = 0;
  private unread = 0;
  private title = "No conversation selected";
  private connected = false;
  private threadCount = 0;
  private healthLine = "";
  private healthAction = "";
  private healthWarning = false;
  private notifications: NotificationSummary = { conversations: 0, bellEnabled: false };

  constructor(options: { input?: Input; output?: Output; error?: Writable; plain?: boolean } = {}) {
    this.input = options.input || process.stdin;
    this.output = options.output || process.stdout;
    this.errorOutput = options.error || process.stderr;
    this.interactive = !options.plain && Boolean(this.input.isTTY && this.output.isTTY) && process.env.TERM !== "dumb";
    let readlineOutput = this.output;
    if (this.interactive) {
      // Readline owns line editing/history/raw mode, but never writes its
      // cursor operations to the real terminal. We render its state in a fixed
      // bottom row instead, including rl.question's confirmation prompt.
      this.virtualOutput = Object.assign(new Writable({
        write: (_chunk, _encoding, callback) => { this.schedule(); callback(); },
      }), { isTTY: true, columns: this.output.columns || 80, rows: this.output.rows || 24 });
      readlineOutput = this.virtualOutput;
      this.output.write(`${ESC}?1049h${ESC}?25l`);
    }
    this.readline = createInterface({
      input: this.input, output: readlineOutput, terminal: this.interactive,
      prompt: "fbterm> ", historySize: 100, removeHistoryDuplicates: true,
    });
    this.readline.once("close", this.dispose);
    this.readline.on("SIGINT", () => this.readline.close());
    if (this.interactive) {
      this.output.on("resize", this.onResize);
      this.input.on("keypress", this.onKeypress);
      process.once("exit", this.dispose);
      this.schedule();
    }
  }

  setContext(context: { title?: string; connected?: boolean; threadCount?: number }) {
    if (context.title !== undefined) this.title = context.title;
    if (context.connected !== undefined) this.connected = context.connected;
    if (context.threadCount !== undefined) this.threadCount = context.threadCount;
    this.schedule();
  }

  setRuntimeHealth(summary: { line: string; action: string; warning: boolean }) {
    this.healthLine = summary.line; this.healthAction = summary.action; this.healthWarning = summary.warning;
    this.schedule();
  }

  setNotifications(summary: NotificationSummary) {
    this.notifications = { ...summary };
    this.schedule();
  }

  bell() {
    // BEL is generated here, never accepted from message text or emitted into
    // redirected/plain output. It must not alter readline or cursor state.
    if (this.interactive && !this.disposed && this.notifications.bellEnabled) this.output.write("\x07");
  }

  followLatest() {
    this.scrollOffset = 0;
    this.unread = 0;
    this.schedule();
  }

  log(text: string) { this.append(text, text.includes("[trace]") ? "trace" : "info"); }
  error(text: string) { this.append(text, "error"); }
  message(text: string, self = false) { this.append(text, self ? "self" : "peer"); }

  private append(text: string, kind: Kind) {
    text = safeText(text);
    if (!this.interactive || this.disposed) {
      (kind === "error" ? this.errorOutput : this.output).write(`${text}\n`);
      return;
    }
    const width = Math.max(2, (this.output.columns || 80) - 1);
    if (this.scrollOffset > 0) {
      this.scrollOffset += wrapText(text, width).length;
      this.unread++;
    }
    this.entries.push({ text, kind });
    if (this.entries.length > 1000) this.entries.splice(0, this.entries.length - 1000);
    this.dirty = true;
    this.schedule();
  }

  private onResize = () => {
    if (this.virtualOutput) {
      this.virtualOutput.columns = this.output.columns || 80;
      this.virtualOutput.rows = this.output.rows || 24;
      this.virtualOutput.emit("resize");
    }
    this.dirty = true;
    this.schedule();
  };

  private onKeypress = (_text: string, key: { name?: string }) => {
    const page = Math.max(1, (this.output.rows || 24) - 7);
    if (key?.name === "pageup") this.scrollOffset += page;
    if (key?.name === "pagedown") {
      this.scrollOffset = Math.max(0, this.scrollOffset - page);
      if (!this.scrollOffset) this.unread = 0;
    }
    this.schedule();
  };

  private schedule() {
    if (!this.interactive || this.disposed || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.disposed) this.render();
    });
  }

  private render() {
    const columns = Math.max(3, this.output.columns || 80);
    const rows = Math.max(2, this.output.rows || 24);
    // Leave the last column unused to avoid autowrap/scroll at bottom right.
    const width = columns - 1;
    const historyHeight = Math.max(0, rows - 5);
    if (this.dirty || this.cachedWidth !== width) {
      this.cachedLines = this.entries.flatMap(entry => wrapText(entry.text, width).map(line =>
        `${colours[entry.kind]}${line}${ESC}0m`));
      this.cachedWidth = width;
      this.dirty = false;
    }
    this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, this.cachedLines.length - historyHeight));
    const end = Math.max(0, this.cachedLines.length - this.scrollOffset);
    const visible = this.cachedLines.slice(Math.max(0, end - historyHeight), end);
    while (visible.length < historyHeight) visible.push("");
    const prompt = this.readline.getPrompt();
    const confirming = prompt !== "fbterm> ";
    const input = inputViewport(confirming ? "answer> " : prompt, this.readline.line, this.readline.cursor, width);
    const status = confirming ? `Confirm: ${prompt}` : this.scrollOffset
      ? `History · ${this.unread} new update(s) · PgDn to return to latest`
      : this.healthAction || `Live · ${this.threadCount} conversations · messages shown here are DOM observations`;
    const alerts = `Alerts: ${this.notifications.conversations} chat${this.notifications.conversations === 1 ? "" : "s"} · bell ${this.notifications.bellEnabled ? "on" : "off"}`;
    const frame = [
      `${ESC}1;34m${fit(`Messenger  ${this.connected ? "connected" : "waiting for browser"}  |  ${this.title}`, width)}${ESC}0m`,
      `${ESC}${this.healthWarning ? "33" : "90"}m${this.healthLine ? fit(this.healthLine, width) : "─".repeat(width)}${ESC}0m`,
      ...visible,
      `${ESC}${confirming ? "33" : "90"}m${fit(status, width)}${ESC}0m`,
      input.text,
      `${ESC}${this.notifications.conversations ? "33" : "90"}m${fit(`${alerts} | Enter run   ↑/↓ history   PgUp/PgDn scroll   Ctrl+C quit`, width)}${ESC}0m`,
    ];
    // On a very short terminal, prioritize status, input and keyboard hints.
    const screen = rows < 5 ? frame.slice(-rows) : frame;
    const paint = screen.map((line, index) => `${ESC}${index + 1};1H${ESC}2K${line}`).join("");
    this.output.write(`${ESC}?25l${paint}${ESC}${rows - 1};${input.cursorColumn + 1}H${ESC}?25h`);
  }

  private dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.output.removeListener("resize", this.onResize);
    this.input.removeListener("keypress", this.onKeypress);
    process.removeListener("exit", this.dispose);
    if (this.interactive) {
      this.input.setRawMode?.(false);
      this.output.write(`${ESC}0m${ESC}?25h${ESC}?1049l`);
    }
  };
}
