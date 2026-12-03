(() => {
  if (globalThis.__fbtermBridgeInstalled) return;
  globalThis.__fbtermBridgeInstalled = true;

  const seenMessages = new Set();
  let lastUrl = "";
  let lastActiveThreadId;
  let scanTimer;
  let lastSnapshotKey = "";

  function getThreadId(value) {
    try {
      const url = new URL(value, location.href);
      if (url.origin !== location.origin) return undefined;
      const pattern = location.hostname === "www.messenger.com" ? /\/t\/([^/?#]+)/ : /\/messages\/t\/([^/?#]+)/;
      const match = url.pathname.match(pattern);
      return match ? decodeURIComponent(match[1]) : undefined;
    } catch {
      return undefined;
    }
  }

  const routeThreadId = () => getThreadId(location.href);

  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
  };

  function collectThreads() {
    const threads = new Map();
    for (const link of document.querySelectorAll('a[href*="/messages/t/"], a[href*="/t/"]')) {
      const href = new URL(link.href, location.href);
      const id = getThreadId(href.href);
      if (!id || !visible(link)) continue;
      const row = link.closest('[role="row"], [role="gridcell"], [role="listitem"]') || link;
      const title = (row.getAttribute("aria-label") || row.innerText || link.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
      if (!title) continue;
      threads.set(id, { id, title: title.slice(0, 180), href: href.href, unread: /unread|chưa đọc/i.test(title) });
    }
    return [...threads.values()].slice(0, 100);
  }

  function findMessageRoot() {
    const main = document.querySelector('[role="main"]') || document.body;
    const composer = main.querySelector('[contenteditable="true"][role="textbox"], textarea[aria-label]');
    if (!composer) return undefined;
    return main;
  }

  function collectMessages(threadId) {
    const root = findMessageRoot();
    if (!root || !threadId) return [];
    let nodes = [...root.querySelectorAll('[data-message-id], [data-testid*="message"], [role="row"]')].filter(visible);
    if (!nodes.length) {
      nodes = [...root.querySelectorAll('[dir="auto"]')].filter(node => visible(node) && node.children.length < 3);
    }
    const messages = [];
    const seenText = new Set();
    for (const node of nodes) {
      const text = (node.innerText || node.textContent || "").trim().replace(/\s+/g, " ");
      if (!text || text.length > 10_000 || seenText.has(text)) continue;
      if (node.matches('[contenteditable="true"], [role="textbox"]') || node.closest('[contenteditable="true"]')) continue;
      if (node.querySelector('[contenteditable="true"], [role="textbox"]')) continue;
      seenText.add(text);
      const messageId = node.getAttribute("data-message-id") || node.closest('[data-message-id]')?.getAttribute("data-message-id");
      const label = node.getAttribute("aria-label") || node.closest('[aria-label]')?.getAttribute("aria-label") || "";
      const sender = /you|sent by you|bạn/i.test(label) ? "You" : (label.match(/(?:from|sent by|từ)\s+([^,]+)/i)?.[1] || "Other");
      const time = node.querySelector("time[datetime]")?.getAttribute("datetime") || undefined;
      const id = messageId || `${threadId}:${sender}:${time || ""}:${messages.length}:${text}`;
      messages.push({ id: id.slice(0, 512), threadId, sender: sender.slice(0, 120), text, timestamp: time, observedAt: Date.now() });
    }
    return messages.slice(-100);
  }

  function emit(type, payload) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
      chrome.runtime.sendMessage({ type, ...payload }, () => {
        const error = chrome.runtime.lastError;
        if (error) console.debug("Messenger Terminal Bridge message was not delivered:", error.message);
      });
    } catch (error) {
      console.debug("Messenger Terminal Bridge extension context is unavailable:", error);
    }
  }

  function scan() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      lastSnapshotKey = "";
    }
    const activeThreadId = routeThreadId();
    const threadChanged = activeThreadId !== lastActiveThreadId;
    const threads = collectThreads();
    const messages = collectMessages(activeThreadId);
    const snapshotKey = JSON.stringify({ url: location.href, activeThreadId, threads, messages: messages.map(message => message.id) });
    if (snapshotKey !== lastSnapshotKey) {
      lastSnapshotKey = snapshotKey;
      emit("page_snapshot", { url: location.href, activeThreadId, threads, messages });
    }
    if (threadChanged) {
      for (const message of messages) seenMessages.add(message.id);
    } else {
      for (const message of messages) {
        if (seenMessages.has(message.id)) continue;
        seenMessages.add(message.id);
        if (seenMessages.size > 5_000) seenMessages.delete(seenMessages.values().next().value);
        if (message.sender !== "You") emit("new_message", { message });
      }
    }
    lastActiveThreadId = activeThreadId;
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 120);
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  setInterval(scan, 2_000);
  setInterval(() => emit("bridge_heartbeat", {}), 15_000);
  scan();

  function openThread(threadId) {
    const link = [...document.querySelectorAll('a[href*="/messages/t/"], a[href*="/t/"]')].find(candidate => getThreadId(candidate.href) === threadId);
    if (!link) throw new Error("Conversation is not present in the loaded Messenger sidebar; scroll the list or open it in Messenger first.");
    link.click();
  }

  async function waitForThread(threadId, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (routeThreadId() === threadId && findMessageRoot()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Messenger did not load the requested conversation in time.");
  }
  async function waitForSentMessage(threadId, text, timeoutMs = 4_000) {
    const expected = text.trim().replace(/\s+/g, " ");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (collectMessages(threadId).some(message => message.sender === "You" && message.text.trim().replace(/\s+/g, " ") === expected)) return true;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return false;
  }

  function findComposer() {
    const root = document.querySelector('[role="main"]') || document;
    return root.querySelector('[contenteditable="true"][role="textbox"], textarea[aria-label], [role="textbox"][contenteditable="true"]');
  }

  function enterText(composer, text) {
    composer.focus();
    if (composer instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(composer, text);
      composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    } else {
      composer.textContent = "";
      composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: null }));
      document.execCommand("insertText", false, text);
      composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
  }

  function clickSend() {
    const root = document.querySelector('[role="main"]') || document;
    const buttons = [...root.querySelectorAll('button, [role="button"]')];
    const send = buttons.find(button => /^(send|send message|gửi|gửi tin nhắn)$/i.test((button.getAttribute("aria-label") || button.innerText || "").trim()));
    if (send && !send.hasAttribute("disabled") && send.getAttribute("aria-disabled") !== "true") {
      send.click();
      return;
    }
    throw new Error("Could not find an enabled Messenger Send button; message was not sent.");
  }

  chrome.runtime.onMessage.addListener((command) => {
    if (!command || typeof command.type !== "string") return;
    if (command.type === "refresh") {
      scan();
      return;
    }
    if (command.type === "open_thread") {
      try {
        openThread(command.threadId);
        emit("notice", { message: `Opening conversation ${command.threadId}` });
      } catch (error) {
        emit("notice", { message: error.message });
      }
      return;
    }
    if (command.type === "send_message") {
      void (async () => {
        const { requestId, threadId, text } = command;
        try {
          if (typeof requestId !== "string" || typeof threadId !== "string" || typeof text !== "string" || !text.trim() || text.length > 10_000) throw new Error("Invalid send request.");
          if (routeThreadId() !== threadId) {
            openThread(threadId);
            await waitForThread(threadId);
          }
          const composer = findComposer();
          if (!composer) throw new Error("Messenger composer is not available.");
          enterText(composer, text);
          await new Promise(resolve => setTimeout(resolve, 150));
          clickSend();
          const confirmed = await waitForSentMessage(threadId, text);
          emit("send_result", confirmed
            ? { requestId, threadId, status: "confirmed" }
            : { requestId, threadId, status: "unknown", error: "Send was clicked, but no matching message appeared. Check Messenger before retrying." });
          scheduleScan();
        } catch (error) {
          emit("send_result", { requestId, threadId, status: "failed", error: error instanceof Error ? error.message : String(error) });
        }
      })();
    }
  });
})();
