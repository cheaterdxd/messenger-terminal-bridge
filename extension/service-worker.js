const HOST_NAME = "com.local.fbterm";
const ALLOWED_HOSTS = new Set(["www.facebook.com", "www.messenger.com"]);
let nativePort;
let reconnectTimer;
let retryDelay = 500;
const messengerTabs = new Map();

function connectNative() {
  if (nativePort) return nativePort;
  try {
    nativePort = chrome.runtime.connectNative(HOST_NAME);
  } catch (error) {
    console.warn("Messenger Terminal Bridge: native host unavailable", error);
    scheduleReconnect();
    return undefined;
  }
  nativePort.onMessage.addListener(message => {
    if (!message || message.type !== "browser_command") return;
    // Creating a port is not proof the native host reached the daemon. Reset
    // backoff only after a real daemon command, not on every failed spawn.
    retryDelay = 500;
    const command = message.command;
    if (!command || !["open_thread", "send_message", "draft_message", "pick_send_button", "set_trace", "refresh"].includes(command.type)) return;
    const tabId = Number.isInteger(command.tabId) ? command.tabId : messengerTabs.get(command.threadId) ?? [...messengerTabs.values()].at(-1);
    if (!Number.isInteger(tabId)) {
      postToNative({ type: "notice", message: "Open Messenger in a tab to use the terminal bridge." });
      return;
    }
    chrome.tabs.sendMessage(tabId, command).catch(error => {
      postToNative({ type: "notice", message: `Could not reach Messenger tab: ${error.message}` });
    });
  });
  nativePort.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    nativePort = undefined;
    if (reason) console.warn("Messenger Terminal Bridge disconnected:", reason);
    scheduleReconnect();
  });
  return nativePort;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connectNative();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 15_000);
}

function postToNative(event) {
  const port = connectNative();
  if (!port) return false;
  try {
    port.postMessage(event);
    return true;
  } catch (error) {
    console.warn("Messenger Terminal Bridge send failed:", error);
    return false;
  }
}

function validPageSender(sender) {
  if (!sender.tab || sender.frameId !== 0 || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname)
      && (url.hostname !== "www.facebook.com" || url.pathname === "/messages" || url.pathname.startsWith("/messages/"));
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!validPageSender(sender) || !message || typeof message.type !== "string") return;
  if (message.type === "bridge_heartbeat") {
    connectNative();
    // A newly awakened worker may have lost its tab map while the page's DOM
    // stayed unchanged. Ask that validated sender for one forced snapshot.
    if (!messengerTabs.size && Number.isInteger(sender.tab.id)) chrome.tabs.sendMessage(sender.tab.id, { type: "refresh" }).catch(() => {});
    return;
  }
  if (!["page_snapshot", "new_message", "send_result", "notice"].includes(message.type)) return;
  const tabId = sender.tab.id;
  if (Number.isInteger(tabId)) {
    if (message.activeThreadId) messengerTabs.set(message.activeThreadId, tabId);
    if (message.threadId) messengerTabs.set(message.threadId, tabId);
    if (Array.isArray(message.threads) && message.threads.length <= 100) {
      for (const thread of message.threads) {
        if (thread && typeof thread.id === "string" && thread.id.length > 0 && thread.id.length <= 512) messengerTabs.set(thread.id, tabId);
      }
    }
  }
  postToNative({ ...message, tabId });
  while (messengerTabs.size > 1_000) messengerTabs.delete(messengerTabs.keys().next().value);
});
chrome.tabs.onRemoved.addListener(tabId => {
  const wasMessenger = [...messengerTabs.values()].includes(tabId);
  for (const [threadId, mappedTabId] of messengerTabs) if (mappedTabId === tabId) messengerTabs.delete(threadId);
  if (wasMessenger && nativePort) postToNative({ type: "notice", message: "A Messenger tab closed.", closedTabId: tabId });
});

chrome.runtime.onStartup.addListener(() => connectNative());
chrome.runtime.onInstalled.addListener(() => connectNative());
