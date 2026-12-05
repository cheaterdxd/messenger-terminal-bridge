import { TerminalUI, safeText } from "./terminal-ui.ts";
import { TerminalNotifications } from "./terminal-notifications.ts";
import { BridgeClient } from "./client.ts";
import { RUNTIME_BUILD } from "./runtime-build.ts";
import { summarizeHealth, type RuntimeHealth } from "./runtime-health.ts";
import type { DaemonState, SafeCommand, SendRecord } from "./api-types.ts";
import { isBrowserCommand, type BridgeEvent, type ChatMessage, type ThreadSummary } from "./shared.ts";

const threads = new Map<string, ThreadSummary>();
const messages = new Map<string, ChatMessage[]>();
let selectedThreadId: string | undefined;
let lastPageSummary: string | undefined;
let shuttingDown = false;
let reviewReserved = false;
const eventsAbort = new AbortController();
let client: BridgeClient;
try { client = await BridgeClient.localOwner(); await client.status(); }
catch { throw new Error("Daemon unavailable. Start `bun run daemon` or `fbterm daemon start` before opening chat."); }
const printedMessageIds = new Set<string>();

const ui = new TerminalUI({ plain: process.argv.includes("--plain") });
const notifications = new TerminalNotifications({ bellEnabled: process.argv.includes("--bell") });
const rl = ui.readline;
let runtimeHealth: RuntimeHealth | undefined;
let streamConnected = false;
let probingHealth = false;
function displayNotifications(ring = false) {
  ui.setNotifications(notifications.summary);
  if (ring) ui.bell();
}
displayNotifications();
function displayHealth() {
  const summary = summarizeHealth(runtimeHealth, RUNTIME_BUILD, { threadId: selectedThreadId });
  ui.setRuntimeHealth(streamConnected ? summary : { line: "API event stream reconnecting", action: "Waiting for current state; no send is replayed. Run health/doctor for details.", warning: true });
}
async function refreshHealth() {
  if (probingHealth || shuttingDown) return;
  probingHealth = true;
  try { runtimeHealth = await client.health({ signal: eventsAbort.signal }); }
  catch { runtimeHealth = undefined; }
  finally { probingHealth = false; if (!shuttingDown) displayHealth(); }
}
const healthTimer = setInterval(() => { void refreshHealth(); }, 5000);
healthTimer.unref();

function sendCommand(command: unknown) {
  if (!isBrowserCommand(command) || command.type === "send_message") { ui.error("Invalid command."); return; }
  void client.command(command as SafeCommand).catch(error => ui.error(error.message));
}
function handleState(state: DaemonState) {
  notifications.baseline(state);
  displayNotifications();
  ui.setContext({ connected: state.connected });
  runtimeHealth = state.health;
  displayHealth();
  handleEvent({ type: "page_snapshot", url: "daemon-cache", activeThreadId: state.activeThreadId, threads: state.threads, messages: state.messages });
}
function reviewValue(value: string) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function approveRequest(send: SendRecord) {
  if (shuttingDown) { reviewReserved = false; return; }
  if (send.status !== "pending") { reviewReserved = false; ui.log(`Request ${send.id} is ${send.status}; no action taken.`); rl.prompt(); return; }
  ui.log(`Approval ${send.id}\nRequested by: ${send.requestedBy}\nRecipient: ${reviewValue(threads.get(send.threadId)?.title || send.threadId)}\nThread: ${reviewValue(send.threadId)}\nText (JSON escaped): ${reviewValue(send.text)}`);
  rl.question("Approve this exact recipient and text? [y/N] ", answer => {
    reviewReserved = false;
    if (/^y(es)?$/i.test(answer.trim())) void client.approveSend(send.id).catch(error => ui.error(error.message));
    else ui.log("Not approved; request will expire.");
    rl.prompt();
  });
}
void (async () => {
  let reported = false;
  while (!shuttingDown) {
    let disconnectReason = "stream ended";
    try {
      for await (const event of client.events({ signal: eventsAbort.signal })) {
        reported = false;
        streamConnected = true;
        if (event.kind === "health") { runtimeHealth = event.health; displayHealth(); }
        else if (event.kind === "state") handleState(event.state);
        else if (event.kind === "browser_event") handleEvent(event.event);
        else if (event.kind === "approval" && event.send.requestedBy !== "owner") ui.log(`Send approval requested: ${event.send.id}. Run approvals, then approve <id> to review.`);
      }
    } catch (error: any) {
      // Never log error.message: a decoder error can contain private payload.
      disconnectReason = Number.isInteger(error?.status) ? `HTTP ${error.status}`
        : typeof error?.code === "string" && /^[A-Z_0-9]{1,40}$/.test(error.code) ? error.code : "stream error";
    }
    if (!shuttingDown) {
      streamConnected = false;
      ui.setContext({ connected: false });
      displayHealth();
      if (!reported) { ui.error(`Daemon event stream disconnected (${disconnectReason}); reconnecting (no send will be retried).`); reported = true; }
      await Bun.sleep(1000);
    }
  }
})();

function handleEvent(event: BridgeEvent) {
  if (!event || typeof event !== "object") return;
  if (event.type === "page_snapshot") {
    displayNotifications(notifications.snapshot(event));
    for (const thread of event.threads) threads.set(thread.id, thread);
    if (event.activeThreadId) selectedThreadId = event.activeThreadId;
    displayHealth();
    ui.setContext({ title: selectedThreadId ? threads.get(selectedThreadId)?.title || selectedThreadId : "No conversation selected", threadCount: threads.size });
    for (const message of event.messages) addMessage(message);
    if (event.activeThreadId) {
      for (const message of messages.get(event.activeThreadId) ?? []) renderMessage(message);
    }
    // Sidebar virtualization changes the visible row count (e.g. 26/27)
    // without changing the conversation. Update the header, not the transcript.
    const summary = event.activeThreadId ?? "";
    if (summary !== lastPageSummary) {
      lastPageSummary = summary;
      ui.log(`\nMessenger: ${event.activeThreadId ? threads.get(event.activeThreadId)?.title || event.activeThreadId : "no conversation open"}. ${event.threads.length} loaded conversation(s).`);
    }
    return;
  }
  if (event.type === "new_message") {
    displayNotifications(notifications.message(event.message));
    addMessage(event.message);
    renderMessage(event.message);
    return;
  }
  if (event.type === "send_result") {
    if (event.status === "confirmed") ui.log(`\nMessage appears in the conversation with ${threads.get(event.threadId)?.title || event.threadId}; delivery/read status is not verified.`);
    else if (event.status === "observed") ui.log(`\nMatching new text appeared in ${threads.get(event.threadId)?.title || event.threadId}, and the composer cleared. The DOM did not identify the sender; delivery/read status is not verified. Check Messenger before retrying.`);
    else if (event.status === "unknown") ui.log(`\nSend result is unknown: ${event.error || "check Messenger before retrying"}`);
    else ui.error(`\nSend failed: ${event.error || "unknown error"}`);
    return;
  }
  if (event.type === "notice") ui.log(`\nBrowser: ${event.message}`);
}

function addMessage(message: ChatMessage) {
  if (!message || typeof message.id !== "string" || typeof message.threadId !== "string" || typeof message.text !== "string") return;
  const list = messages.get(message.threadId) ?? [];
  const existing = list.findIndex(item => item.id === message.id);
  if (existing === -1) list.push(message);
  else list[existing] = message;
  if (list.length > 300) list.splice(0, list.length - 300);
  messages.set(message.threadId, list);
}
function renderMessage(message: ChatMessage, force = false) {
  if (!force && printedMessageIds.has(message.id)) return;
  printedMessageIds.add(message.id);
  if (printedMessageIds.size > 3_000) printedMessageIds.delete(printedMessageIds.values().next().value!);
  const thread = threads.get(message.threadId);
  ui.message(`[${thread?.title || message.threadId}] ${message.sender}: ${message.text}`, message.sender === "You");
}

function showThreads() {
  if (!threads.size) {
    ui.log("No conversations detected yet. Keep Messenger open on its Messages view, then run `refresh`.");
    return;
  }
  for (const thread of threads.values()) {
    const marker = thread.id === selectedThreadId ? "*" : " ";
    ui.log(`${marker} ${thread.id}\t${thread.unread ? "[unread] " : ""}${thread.title}`);
  }
}

function showMessages(threadId: string) {
  const thread = threads.get(threadId);
  selectedThreadId = threadId;
  ui.setContext({ title: thread?.title || threadId });
  ui.log(`\n--- ${thread?.title || threadId} ---`);
  const list = messages.get(threadId) ?? [];
  if (!list.length) ui.log("No messages detected. The conversation may still be loading or Messenger's DOM changed.");
  for (const message of list) renderMessage(message, true);
  ui.log("----------------------");
}

ui.log("Messenger Terminal Bridge — replies are sent only after confirmation.");
ui.log("Commands: list | open <id> | send <text> | draft <text> | notifications [clear] | bell on/off | approvals | approve <id> | pick-send | trace on/off | health | refresh | help | quit");
rl.prompt();
rl.on("line", line => {
  if (reviewReserved) { ui.log("Waiting for the current approval review; no additional command was executed."); rl.prompt(); return; }
  ui.followLatest();
  if (ui.interactive && line.trim()) ui.log(`> ${line}`);
  const [command, ...rest] = line.trim().split(/\s+/);
  const argument = rest.join(" ");
  switch (command?.toLowerCase()) {
    case "list": showThreads(); break;
    case "notifications": {
      if (argument === "clear") {
        notifications.clear();
        displayNotifications();
        ui.log("Local alerts cleared. Messenger read state is unchanged.");
      } else if (argument) ui.log("Usage: notifications [clear]");
      else {
        const ids = notifications.threadIds;
        ui.log(`Alerts: ${ids.length} conversation(s). Bell ${notifications.summary.bellEnabled ? "on" : "off"} (interactive terminal only).`);
        for (const id of ids) ui.log(`[update] ${id}\t${threads.get(id)?.title || "Unknown conversation"}`);
        ui.log("Counts are observed conversations, not message counts. Use notifications clear to acknowledge locally.");
      }
      break;
    }
    case "bell": {
      if (!/^(on|off)$/i.test(argument)) ui.log("Usage: bell on | bell off");
      else {
        notifications.setBell(argument.toLowerCase() === "on");
        displayNotifications();
        ui.log(`Bell ${notifications.summary.bellEnabled ? "on" : "off"} for this chat session.${ui.interactive ? "" : " Sound is suppressed in plain/non-TTY output."}`);
      }
      break;
    }
    case "open": {
      if (!argument) ui.log("Usage: open <conversation-id>");
      else {
        selectedThreadId = argument;
        sendCommand({ type: "open_thread", threadId: argument });
        showMessages(argument);
      }
      break;
    }
    case "send": {
      const text = line.trim().replace(/^send\s*/i, "");
      if (!selectedThreadId) ui.log("Open a conversation first with `open <id>`.");
      else if (!text.trim()) ui.log("Usage: send <message text>");
      else {
        const threadId = selectedThreadId;
        const recipient = safeText(threads.get(threadId)?.title || threadId).replace(/\n/g, " ");
        reviewReserved = true;
        rl.question(`Send to ${recipient}? [y/N] `, answer => {
          reviewReserved = false;
          if (/^y(es)?$/i.test(answer.trim())) {
            void client.requestSend(threadId, text).then(send => client.approveSend(send.id)).catch(error => ui.error(error.message));
          } else ui.log("Cancelled.");
          rl.prompt();
        });
        return;
      }
      break;
    }
    case "draft": {
      const text = line.trim().replace(/^draft\s*/i, "");
      if (!selectedThreadId) ui.log("Open a conversation first with `open <id>`.");
      else if (!text.trim()) ui.log("Usage: draft <message text>");
      else sendCommand({ type: "draft_message", threadId: selectedThreadId, text });
      break;
    }
    case "health":
      void refreshHealth().then(() => ui.log(JSON.stringify({ expected: RUNTIME_BUILD, observed: runtimeHealth || null, guidance: summarizeHealth(runtimeHealth, RUNTIME_BUILD, { threadId: selectedThreadId }) }, null, 2)));
      break;
    case "approvals":
      void client.approvals().then(sends => { if (!sends.length) ui.log("No pending approvals."); for (const send of sends) ui.log(`${send.id}\nRequested by: ${send.requestedBy}\nTo: ${reviewValue(threads.get(send.threadId)?.title || send.threadId)}\nThread: ${reviewValue(send.threadId)}\nText (JSON escaped): ${reviewValue(send.text)}`); }).catch(error => ui.error(error.message));
      break;
    case "approve":
      if (!argument) { ui.log("Usage: approve <request-id>"); break; }
      reviewReserved = true;
      void client.sendResult(argument).then(approveRequest).catch(error => { reviewReserved = false; ui.error(error.message); rl.prompt(); });
      return;
    case "pick-send":
      if (!selectedThreadId) ui.log("Open a conversation first with `open <id>`.");
      else sendCommand({ type: "pick_send_button", threadId: selectedThreadId });
      break;
    case "trace":
      if (!/^(on|off)$/i.test(argument)) ui.log("Usage: trace on | trace off");
      else if (!selectedThreadId) ui.log("Open a conversation first with `open <id>`.");
      else sendCommand({ type: "set_trace", threadId: selectedThreadId, enabled: argument.toLowerCase() === "on" });
      break;
    case "refresh": sendCommand({ type: "refresh" }); break;
    case "help": ui.log("list — show loaded conversations\nopen <id> — switch the background Messenger tab\nnotifications [clear] — list/acknowledge local conversation alerts; does not mark Messenger read\nbell on/off — toggle sound for this session (interactive terminal only; --bell enables at startup)\nsend <text> — confirm, then send a message\ndraft <text> — fill the composer only; click Send yourself in Messenger\npick-send — select the Send button in the Messenger tab (selection does not send)\ntrace on/off — trace editor state and message identity transitions (no message text)\napprovals — list external send requests awaiting owner approval\napprove <id> — review recipient/text and confirm one request\nhealth — show runtime identities and suggested reload/restart action\nrefresh — rescan the current Messenger page\nquit — close chat (daemon keeps running)"); break;
    case "quit": case "exit": rl.close(); return;
    case undefined: break;
    default: ui.log("Unknown command. Type `help`.");
  }
  rl.prompt();
});

process.once("SIGTERM", () => rl.close());

rl.on("close", () => {
  shuttingDown = true;
  clearInterval(healthTimer);
  eventsAbort.abort();
  ui.log("Bye. Daemon is still running.");
});
