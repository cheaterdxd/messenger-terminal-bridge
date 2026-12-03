import { createServer, type Socket } from "node:net";
import { chmod, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { JsonLineDecoder, isBridgeEvent, isBrowserCommand, isRecord, type ChatMessage, type ThreadSummary } from "./shared.ts";

const stateDir = join(homedir(), ".local", "share", "fbterm");
const socketPath = join(stateDir, "bridge.sock");
const threads = new Map<string, ThreadSummary>();
const messages = new Map<string, ChatMessage[]>();
const clients = new Set<Socket>();
let selectedThreadId: string | undefined;
let nextRequest = 0;
let ownsSocket = false;
let shuttingDown = false;
const printedMessageIds = new Set<string>();

await mkdir(stateDir, { recursive: true, mode: 0o700 });
await chmod(stateDir, 0o700);
const server = createServer(socket => {
  clients.add(socket);
  const decoder = new JsonLineDecoder();
  socket.on("data", chunk => {
    try {
      for (const value of decoder.push(chunk)) {
        if (isRecord(value) && value.type === "browser_event" && isBridgeEvent(value.event)) handleEvent(value.event);
      }
    } catch (error) {
      console.error(`Invalid bridge event: ${error instanceof Error ? error.message : error}`);
      socket.destroy();
    }
  });
  socket.on("close", () => clients.delete(socket));
  socket.on("error", () => clients.delete(socket));
  writeSocket(socket, { type: "terminal_connected" });
  console.log("Browser bridge connected.");
});

function writeSocket(socket: Socket, value: unknown) {
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > 1024 * 1024) return;
  socket.write(`${body}\n`);
}

function sendCommand(command: unknown) {
  if (!isBrowserCommand(command)) {
    console.log("Invalid command.");
    return;
  }
  if (!clients.size) {
    console.log("Browser extension is not connected. Open the Messenger tab and reload it.");
    return;
  }
  const frame = { type: "terminal_command", command };
  for (const client of clients) writeSocket(client, frame);
}

function handleEvent(event: BridgeEvent) {
  if (!event || typeof event !== "object") return;
  if (event.type === "page_snapshot") {
    for (const thread of event.threads) threads.set(thread.id, thread);
    if (event.activeThreadId) selectedThreadId = event.activeThreadId;
    for (const message of event.messages) addMessage(message);
    if (event.activeThreadId) {
      for (const message of messages.get(event.activeThreadId) ?? []) renderMessage(message);
    }
    console.log(`\nMessenger page ready: ${event.activeThreadId ? `active conversation ${event.activeThreadId}` : "no conversation open"}. ${event.threads.length} loaded conversation(s).`);
    return;
  }
  if (event.type === "new_message") {
    addMessage(event.message);
    renderMessage(event.message);
    return;
  }
  if (event.type === "send_result") {
    if (event.status === "confirmed") console.log(`\nMessage appears in the conversation with ${threads.get(event.threadId)?.title || event.threadId}; delivery/read status is not verified.`);
    else if (event.status === "unknown") console.log(`\nSend result is unknown: ${event.error || "check Messenger before retrying"}`);
    else console.log(`\nSend failed: ${event.error || "unknown error"}`);
    return;
  }
  if (event.type === "notice") console.log(`\nBrowser: ${event.message}`);
}

function addMessage(message: ChatMessage) {
  if (!message || typeof message.id !== "string" || typeof message.threadId !== "string" || typeof message.text !== "string") return;
  const list = messages.get(message.threadId) ?? [];
  if (!list.some(item => item.id === message.id)) list.push(message);
  if (list.length > 300) list.splice(0, list.length - 300);
  messages.set(message.threadId, list);
}
function renderMessage(message: ChatMessage, force = false) {
  if (!force && printedMessageIds.has(message.id)) return;
  printedMessageIds.add(message.id);
  if (printedMessageIds.size > 3_000) printedMessageIds.delete(printedMessageIds.values().next().value!);
  const thread = threads.get(message.threadId);
  console.log(`\n[${thread?.title || message.threadId}] ${message.sender}: ${message.text}`);
}

function showThreads() {
  if (!threads.size) {
    console.log("No conversations detected yet. Keep Messenger open on its Messages view, then run `refresh`.");
    return;
  }
  for (const thread of threads.values()) {
    const marker = thread.id === selectedThreadId ? "*" : " ";
    console.log(`${marker} ${thread.id}\t${thread.unread ? "[unread] " : ""}${thread.title}`);
  }
}

function showMessages(threadId: string) {
  const thread = threads.get(threadId);
  selectedThreadId = threadId;
  console.log(`\n--- ${thread?.title || threadId} ---`);
  const list = messages.get(threadId) ?? [];
  if (!list.length) console.log("No messages detected. The conversation may still be loading or Messenger's DOM changed.");
  for (const message of list) renderMessage(message, true);
  console.log("----------------------");
}

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "fbterm> " });
console.log("Messenger Terminal Bridge — replies are sent only after confirmation.");
console.log("Commands: list | open <id> | send <text> | refresh | help | quit");
rl.prompt();
rl.on("line", line => {
  const [command, ...rest] = line.trim().split(/\s+/);
  const argument = rest.join(" ");
  switch (command?.toLowerCase()) {
    case "list": showThreads(); break;
    case "open": {
      if (!argument) console.log("Usage: open <conversation-id>");
      else {
        selectedThreadId = argument;
        sendCommand({ type: "open_thread", threadId: argument });
        showMessages(argument);
      }
      break;
    }
    case "send": {
      const text = line.trim().replace(/^send\s*/i, "");
      if (!selectedThreadId) console.log("Open a conversation first with `open <id>`.");
      else if (!text.trim()) console.log("Usage: send <message text>");
      else {
        const threadId = selectedThreadId;
        rl.question(`Send to ${threads.get(threadId)?.title || threadId}? [y/N] `, answer => {
          if (/^y(es)?$/i.test(answer.trim())) {
            sendCommand({ type: "send_message", threadId, text, requestId: `send-${Date.now()}-${++nextRequest}` });
          } else console.log("Cancelled.");
          rl.prompt();
        });
        return;
      }
      break;
    }
    case "refresh": sendCommand({ type: "refresh" }); break;
    case "help": console.log("list — show loaded conversations\nopen <id> — switch the background Messenger tab\nsend <text> — confirm, then send a message\nrefresh — rescan the current Messenger page\nquit — exit"); break;
    case "quit": case "exit": rl.close(); return;
    case undefined: break;
    default: console.log("Unknown command. Type `help`.");
  }
  rl.prompt();
});

rl.on("close", () => {
  shuttingDown = true;
  for (const client of clients) client.destroy();
  if (server.listening) server.close(() => { if (ownsSocket) void rm(socketPath, { force: true }); });
  console.log("Bye.");
});

server.on("error", error => {
  console.error(`Could not start bridge socket at ${socketPath}: ${error.message}. If another client is running, keep it; otherwise remove a stale socket.`);
  process.exitCode = 1;
  rl.close();
});
server.listen(socketPath, () => {
  ownsSocket = true;
  if (shuttingDown) {
    server.close(() => { void rm(socketPath, { force: true }); });
    return;
  }
  void chmod(socketPath, 0o600).catch(error => console.error(`Could not restrict socket permissions: ${error.message}`));
  console.log(`Waiting for the browser extension at ${socketPath}`);
});
