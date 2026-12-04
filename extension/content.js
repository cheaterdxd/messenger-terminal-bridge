(() => {
  if (globalThis.__fbtermBridgeInstalled) return;
  globalThis.__fbtermBridgeInstalled = true;
  const CONTENT_BUILD = globalThis.__FBTERM_BUILD__;

  const seenMessages = new Set();
  let lastUrl = "";
  let lastActiveThreadId;
  let scanTimer;
  let lastSnapshotKey = "";
  let pickedSendButton;
  let stopPicking;
  let sendInProgress = false;
  let traceEnabled = false;
  let lastSendAttempt;
  const identityStates = new Map();

  function trace(stage, details = {}) {
    if (traceEnabled) emit("notice", { message: `[trace] ${JSON.stringify({ stage, ...details })}`.slice(0, 1900) });
  }

  function composerDiagnostic(composer) {
    return {
      connected: Boolean(composer?.isConnected), focused: document.activeElement === composer,
      documentFocused: document.hasFocus(), visibility: document.visibilityState,
      innerTextLength: composer?.innerText?.length ?? 0, textContentLength: composer?.textContent?.length ?? 0,
      paragraphs: composer?.querySelectorAll("p").length ?? 0,
      lexical: composer?.getAttribute("data-lexical-editor") === "true",
    };
  }

  const normalizeText = value => value.trim().replace(/\s+/g, " ");
  const semanticMessageSelector = '[aria-roledescription="tin nhắn" i], [aria-roledescription="message" i]';

  function readSemanticMessage(node) {
    const element = node.matches(semanticMessageSelector) ? node : node.querySelector(semanticMessageSelector);
    const label = element?.getAttribute("aria-label")?.trim();
    if (!label) return undefined;
    // Observed Messenger format: "Lúc 14:12, Bạn: <message>".
    // Parse the envelope only; preserve colons, newlines and status-like words
    // inside the actual message. Do not guess authors from arbitrary row labels.
    const match = label.match(/^(?:(?:lúc|at)\s+([^,]+),\s*)?([^:\r\n]+):\s?([\s\S]*)$/iu);
    if (!match || (/^(?:lúc|at)\s/iu.test(label) && !match[1])) return undefined;
    const author = match[2].trim();
    if (!author || !match[3].trim()) return undefined;
    return {
      element,
      sender: /^(?:bạn|you)$/iu.test(author) ? "You" : author,
      text: match[3].trim(),
      time: match[1]?.trim(),
    };
  }
  function textHash(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16);
  }
  function threadTitle(link, row) {
    // A sidebar row also contains the draft, preview and relative timestamp.
    const name = [...link.querySelectorAll('[dir="auto"]')].find(node => visible(node) && !node.querySelector('[dir="auto"]'));
    const raw = name?.innerText || name?.textContent || link.innerText || link.getAttribute("aria-label") || row.innerText || "";
    return raw.split(/\r?\n/).map(line => line.trim()).find(Boolean)?.slice(0, 180) || "";
  }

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
      const title = threadTitle(link, row);
      if (!title) continue;
      const label = row.getAttribute("aria-label") || row.innerText || "";
      threads.set(id, { id, title, href: href.href, unread: /unread|chưa đọc/i.test(label) });
    }
    return [...threads.values()].slice(0, 100);
  }

  function findMessageRoot() {
    const composer = findComposer();
    if (!composer) return undefined;
    const main = composer.closest('[role="main"]') || document.body;
    for (let ancestor = composer.parentElement; ancestor && main.contains(ancestor); ancestor = ancestor.parentElement) {
      if ([...ancestor.querySelectorAll(`[data-message-id], [role="row"], ${semanticMessageSelector}`)].some(row =>
        !row.contains(composer) && !row.closest('a[href*="/t/"], [role="navigation"]')
      )) return ancestor;
      if (ancestor === main) break;
    }
    return main;
  }

  function reconcileMessageIdentities(threadId, entries) {
    let state = identityStates.get(threadId);
    if (!state) {
      state = { previous: [], aliases: new Map(), traceKey: "" };
      identityStates.set(threadId, state);
      if (identityStates.size > 20) identityStates.delete(identityStates.keys().next().value);
    }
    const rawIds = new Set(entries.map(entry => entry.message.id));
    const usedIds = new Set();
    const current = [];
    const attempt = lastSendAttempt?.threadId === threadId && Date.now() < lastSendAttempt.expiresAt ? lastSendAttempt : undefined;
    for (const [index, entry] of entries.entries()) {
      const rawId = entry.message.id;
      let canonical = state.aliases.get(rawId);
      let reason = "known-id";
      if (!canonical) {
        const sameNode = state.previous.find(previous => previous.element === entry.element
          && previous.message.text === entry.message.text && !rawIds.has(previous.rawId));
        if (sameNode) { canonical = sameNode.message.id; reason = "same-node-new-id"; }
        // A sent optimistic bubble can also be fully remounted. Reuse its
        // identity only for the tracked outgoing echo, if its old ID vanished,
        // its text/author/slot are unchanged and every other slot is stable.
        const previous = state.previous[index];
        if (!canonical && attempt?.messageId && previous?.message.id === attempt.messageId
          && state.previous.length === entries.length && !rawIds.has(previous.rawId)
          && previous.message.text === entry.message.text
          && previous.message.sender === "You" && entry.message.sender === "You"
          && state.previous.every((other, slot) => slot === index
            || (state.aliases.get(entries[slot].message.id) || entries[slot].message.id) === other.message.id)) {
          canonical = previous.message.id;
          reason = "outgoing-echo-remounted";
        }
        canonical ||= rawId;
        state.aliases.set(rawId, canonical);
        if (state.aliases.size > 1000) state.aliases.delete(state.aliases.keys().next().value);
        if (canonical !== rawId) trace("message.rekey", {
          reason, rawIdHash: textHash(rawId), logicalIdHash: textHash(canonical), textLength: entry.message.text.length,
        });
      }
      if (usedIds.has(canonical)) continue;
      usedIds.add(canonical);
      current.push({ ...entry, rawId, message: { ...entry.message, id: canonical } });
    }
    if (attempt && !attempt.messageId) {
      const candidates = current.filter(({ message }) => message.sender === "You"
        && normalizeText(message.text) === attempt.text && !attempt.previousIds.has(message.id));
      if (candidates.length === 1) attempt.messageId = candidates[0].message.id;
    }
    state.previous = current;
    const diagnostics = current.map(({ rawId, message, source }) => ({
      rawIdHash: textHash(rawId), logicalIdHash: textHash(message.id), source,
      sender: message.sender === "You" ? "self" : message.sender === "Other" ? "unknown" : "peer", textLength: message.text.length,
    }));
    const traceKey = JSON.stringify(diagnostics);
    if (traceKey !== state.traceKey) {
      state.traceKey = traceKey;
      trace("messages.snapshot", { count: current.length, tail: diagnostics.slice(-8) });
    }
    return current.map(entry => entry.message);
  }

  function collectMessages(threadId) {
    const root = findMessageRoot();
    if (!root || !threadId) return [];
    const payloadSelector = '[data-ad-rendering-role="message"], [data-testid="message-text"], [data-testid="message_text"]';
    // Read each logical message once. A generic [data-testid*="message"]
    // also matches status widgets and accessibility copies, not just messages.
    const identified = [...root.querySelectorAll('[data-message-id]')]
      .filter(node => !node.parentElement?.closest('[data-message-id]'));
    const semantic = [...root.querySelectorAll(semanticMessageSelector)].filter(node =>
      !node.closest('[data-message-id]') && !node.parentElement?.closest(semanticMessageSelector)
    );
    const rows = [...root.querySelectorAll('[role="row"]')].filter(node =>
      !node.closest(`[data-message-id], ${semanticMessageSelector}`)
      && !node.querySelector(`[data-message-id], [role="row"], ${semanticMessageSelector}`)
    );
    let nodes = [...identified, ...semantic, ...rows];
    nodes.sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
    if (!nodes.length) nodes = [...root.querySelectorAll(payloadSelector)]
      .filter(node => !node.parentElement?.closest(payloadSelector));
    nodes = nodes.filter(node => visible(node) && !node.closest('a[href*="/t/"], [role="navigation"]'));
    if (!nodes.length) {
      const grid = root.querySelector('[role="grid"][aria-label]');
      if (!grid) return [];
      nodes = [...grid.querySelectorAll('[dir="auto"]')].filter(node => visible(node) && !node.querySelector('[dir="auto"]'));
    }
    const messages = [];
    const occurrences = new Map();
    const collectedIds = new Set();
    const deliveryStatus = value => /^(?:đã gửi|đã chuyển|đã nhận|đã xem|sent|delivered|seen|read)$/iu.test(normalizeText(value));
    const activeLink = [...document.querySelectorAll('a[href*="/t/"]')].find(link => getThreadId(link.href) === threadId);
    const title = activeLink ? threadTitle(activeLink, activeLink) : "";
    for (const node of nodes) {
      const semanticMessage = readSemanticMessage(node);
      const metadata = value => /^(?:you sent|bạn đã gửi)$/iu.test(value) || (title && value === title);
      const payload = node.matches(payloadSelector) ? node : node.querySelector(payloadSelector);
      const body = payload || node;
      const excluded = 'button, [role="button"], [role="heading"], [role="status"], [data-testid*="status"], time';
      let bubbles = [...body.querySelectorAll('[dir="auto"]')].filter(element =>
        !element.querySelector('[dir="auto"]') && visible(element) && !element.closest(excluded)
      );
      // Prefer one accessibility representation, but don't drop a visible
      // bubble merely because all its text is aria-hidden.
      const accessible = bubbles.filter(element => !element.closest('[aria-hidden="true"]'));
      if (accessible.length) bubbles = accessible;
      let parts = (bubbles.length ? bubbles.map(element => element.innerText || element.textContent || "")
        : (body.innerText || body.textContent || "").split(/\r?\n/)).map(part => part.trim()).filter(Boolean);
      if (!payload) while (parts.length > 1 && metadata(parts[0])) parts.shift();
      const statusNodes = [...node.querySelectorAll('[role="status"], [data-testid*="status"], [aria-label]')];
      let outgoingStatus = statusNodes.some(element => (!payload || !body.contains(element))
        && deliveryStatus(element.getAttribute("aria-label") || element.innerText || element.textContent || ""));
      // In the broad DOM fallback, status is often an unlabelled final line.
      // Never strip it from an explicit message-text payload or a lone bubble:
      // a real user can legitimately send the words "Đã gửi".
      if (!payload && parts.length > 1 && deliveryStatus(parts.at(-1))) {
        parts.pop();
        outgoingStatus = true;
      }
      const text = semanticMessage?.text ?? parts.join("\n");
      if (!text || text.length > 10_000) continue;
      if (node.matches('[contenteditable="true"], [role="textbox"]') || node.closest('[contenteditable="true"]')) continue;
      if (node.querySelector('[contenteditable="true"], [role="textbox"]')) continue;
      const messageId = semanticMessage?.element.getAttribute("data-message-id")
        || node.getAttribute("data-message-id") || node.closest('[data-message-id]')?.getAttribute("data-message-id");
      const label = node.getAttribute("aria-label") || node.closest('[aria-label]')?.getAttribute("aria-label") || "";
      const rowText = (node.innerText || node.textContent || "").trim();
      const outgoing = outgoingStatus || /^(?:you$|you sent\b|sent by you\b|bạn$|bạn đã gửi\b)/iu.test(label)
        || /^(?:you sent|bạn đã gửi)(?:\s|$)/iu.test(rowText);
      const sender = semanticMessage?.sender ?? (outgoing ? "You" : (label.match(/(?:from|sent by|từ)\s+([^,]+)/i)?.[1] || "Other"));
      const time = node.querySelector("time[datetime]")?.getAttribute("datetime") || semanticMessage?.time || undefined;
      // Direction labels/status can arrive after the bubble. They must not
      // change its fallback identity and print the same message a second time.
      const key = `${threadId}:${time || ""}:${text}`;
      const occurrence = occurrences.get(key) || 0;
      occurrences.set(key, occurrence + 1);
      const id = messageId ? `thread-${textHash(threadId)}:${messageId}` : `thread-${textHash(threadId)}:fallback:${textHash(key)}:${occurrence}`;
      const boundedId = id.slice(0, 512);
      if (collectedIds.has(boundedId)) continue;
      collectedIds.add(boundedId);
      messages.push({
        element: semanticMessage?.element || node,
        source: semanticMessage ? "semantic" : messageId ? "native" : "fallback",
        message: { id: boundedId, threadId, sender: sender.slice(0, 120), text, timestamp: time, observedAt: Date.now() },
      });
    }
    return reconcileMessageIdentities(threadId, messages.slice(-100));
  }

  function emit(type, payload) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) return;
      const withHealth = type === "page_snapshot" || type === "bridge_heartbeat" || type === "send_result";
      const composer = withHealth ? findComposer() : undefined;
      const pageHealth = withHealth ? {
        threadId: routeThreadId(), editorAvailable: Boolean(composer?.isConnected),
        editorWritable: Boolean(composer?.isConnected && !composer.hasAttribute("disabled") && !composer.hasAttribute("readonly")
          && composer.getAttribute("aria-disabled") !== "true" && composer.getAttribute("aria-readonly") !== "true"),
        visibility: ["visible", "hidden"].includes(document.visibilityState) ? document.visibilityState : "unknown",
      } : undefined;
      chrome.runtime.sendMessage({ type, ...payload, ...(withHealth ? { bridgeBuild: CONTENT_BUILD, pageHealth } : {}) }, () => {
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
    const snapshotKey = JSON.stringify({ url: location.href, activeThreadId, threads, messages: messages.map(({ id, sender, text }) => ({ id, sender, text })) });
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
  async function waitForSentMessage(threadId, text, previousIds, timeoutMs = 4_000) {
    const expected = text.trim().replace(/\s+/g, " ");
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (routeThreadId() !== threadId) return "unknown";
      const matches = collectMessages(threadId).filter(message => !previousIds.has(message.id) && normalizeText(message.text) === expected);
      if (matches.some(message => message.sender === "You")) return "confirmed";
      const composer = findComposer();
      if (matches.length && composer && !normalizeText(composerText(composer))) return "observed";
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return "unknown";
  }

  function findComposer() {
    const candidates = [...document.querySelectorAll('[role="main"] [contenteditable="true"][role="textbox"], [role="main"] textarea[aria-label]')];
    return candidates.find(visible);
  }

  function composerText(composer) {
    return composer instanceof HTMLTextAreaElement ? composer.value : composer.innerText || composer.textContent || "";
  }

  function insertionContainer(composer) {
    const editableBlock = element => visible(element) && !element.closest('[contenteditable="false"]');
    return [...composer.querySelectorAll("p")].find(editableBlock)
      || [...composer.querySelectorAll(":scope > div")].find(editableBlock) || composer;
  }

  function checkedComposer(threadId, text) {
    if (routeThreadId() !== threadId) throw new Error("Conversation changed while preparing the editor; nothing was inserted or clicked.");
    const composer = findComposer();
    if (!composer || !composer.isConnected) throw new Error("Messenger composer is not available.");
    if (composer.hasAttribute("disabled") || composer.hasAttribute("readonly")
      || composer.getAttribute("aria-disabled") === "true" || composer.getAttribute("aria-readonly") === "true") {
      throw new Error("Messenger composer is not writable; nothing was inserted or clicked.");
    }
    const existing = composerText(composer);
    if (normalizeText(existing) && normalizeText(existing) !== normalizeText(text)) throw new Error("Messenger already contains a draft. Clear it in the browser before sending; your draft was not overwritten.");
    return composer;
  }

  async function readyComposer(threadId, text) {
    const start = Date.now();
    const initial = checkedComposer(threadId, text);
    const initialContainer = insertionContainer(initial);
    // One best-effort focus and one settling yield, not a polling deadline.
    // Background Chrome timers can run much later than requested; exceeding
    // 1.5s did not prove the DOM was changing. Paragraph identity is not a
    // readiness signal either: Lexical can replace <p> without changing text.
    if (document.activeElement !== initial) {
      trace("compose.focus", composerDiagnostic(initial));
      initial.focus({ preventScroll: true });
    }
    await new Promise(resolve => setTimeout(resolve, 150));
    const live = checkedComposer(threadId, text);
    trace("compose.ready", { ...composerDiagnostic(live), waitedMs: Date.now() - start,
      sameNode: initial === live, sameContainer: initialContainer === insertionContainer(live) });
    return live;
  }

  function enterText(composer, text) {
    // A failed send may already have left precisely this draft in the editor.
    // Replaying insertion can duplicate it in React/Lexical's internal state.
    if (normalizeText(composerText(composer)) === normalizeText(text)) return;
    // readyComposer already made the one best-effort focus request. Do not
    // trigger another editor initialization immediately before insertion.
    if (composer instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(composer, text);
      composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    } else {
      // Let the browser perform ONE editing operation. Direct textContent
      // mutation bypasses React/Lexical, and synthetic input events in addition
      // to execCommand's native input can cause duplicate text.
      const selection = window.getSelection();
      if (!selection) throw new Error("Cannot select the Messenger composer. Use the browser to enter this message manually.");
      const range = document.createRange();
      // The draft is empty here (different non-empty drafts are rejected by
      // the caller). Keep Lexical's <p><br></p> scaffold: selecting the entire
      // editable can replace that paragraph with a top-level text node which
      // the editor then discards during reconciliation.
      range.selectNodeContents(insertionContainer(composer));
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand("insertText", false, text)) {
        throw new Error("Browser could not insert the message. No send was attempted; enter the text manually in Messenger.");
      }
    }
  }

  const buttonSelector = 'button, [role="button"], input[type="submit"]';
  function isSendButton(button) {
    // Messenger's actual Send control may be a div[role=button], with a
    // keyboard-hint accessible name rather than simply "Send" / "Gửi".
    const labelledBy = (button.getAttribute("aria-labelledby") || "").split(/\s+/)
      .map(id => document.getElementById(id)?.textContent || "").join(" ");
    const names = [button.getAttribute("aria-label"), button.getAttribute("title"), labelledBy,
      button.querySelector("svg title")?.textContent, button.innerText || button.textContent];
    return names.some(name => name && /^(?:send(?: message)?|gửi(?: tin nhắn)?|(?:press|hit) enter to send|(?:nhấn|bấm) enter để gửi)(?:\s*[([](?:ctrl\s*\+\s*)?enter[)\]])?$/iu
      .test(normalizeText(name).normalize("NFC")));
  }

  function buttonIdentity(button) {
    const attributes = ["role", "aria-label", "title", "data-testid", "type"]
      .map(name => button.getAttribute(name) || "");
    const text = normalizeText(button.textContent || "");
    // Ignore generated classes, styles and colours. Match the actual vector
    // geometry, including transforms and the SVG coordinate system.
    const shapeAttributes = ["d", "points", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "href", "xlink:href", "transform"];
    const icons = [...button.querySelectorAll("svg")].map(svg => {
      const shapes = [...svg.querySelectorAll("path[d], polygon[points], polyline[points], circle[r], ellipse[rx], rect[width], line, use")]
        .map(shape => {
          const transforms = [];
          for (let parent = shape.parentElement; parent && parent !== svg; parent = parent.parentElement) {
            transforms.push(parent.getAttribute("transform") || "");
          }
          return [shape.localName, shapeAttributes.map(name => shape.getAttribute(name) || ""), transforms];
        });
      return [svg.getAttribute("viewBox") || "", svg.getAttribute("transform") || "", shapes];
    }).filter(icon => icon[2].length);
    const iconSignature = icons.length ? JSON.stringify(icons) : "";
    return {
      signature: JSON.stringify([button.localName, attributes, text]),
      iconSignature,
      // Position, class names and role alone don't identify a Send button.
      canRebind: Boolean(iconSignature || attributes[1] || attributes[2] || attributes[3] || text),
    };
  }

  function pickedButtonScope(root) {
    let scope = findComposer()?.parentElement;
    for (let depth = 0; scope && depth < pickedSendButton.scopeDepth; depth++) scope = scope.parentElement;
    return scope && root.contains(scope) ? scope : undefined;
  }

  function resolvePickedButton(root) {
    const picked = pickedSendButton;
    const scope = pickedButtonScope(root);
    if (!scope) return undefined;
    if (!picked.canRebind) {
      // An unlabelled icon without an identifiable SVG is usable only while
      // that exact original node is still present. Never rebind by position.
      return picked.element.isConnected && scope.contains(picked.element) && visible(picked.element)
        && buttonIdentity(picked.element).signature === picked.signature ? picked.element : undefined;
    }
    const matches = [...scope.querySelectorAll(buttonSelector)].filter(button => {
      if (!visible(button)) return false;
      const identity = buttonIdentity(button);
      return picked.iconSignature ? identity.iconSignature === picked.iconSignature : identity.signature === picked.signature;
    });
    if (matches.length > 1) throw new Error("Multiple buttons match your selected Send icon or label. Nothing was clicked; run pick-send again.");
    if (matches.length === 1) {
      picked.element = matches[0];
      return matches[0];
    }
    return undefined;
  }

  function startPicking(threadId) {
    if (sendInProgress) throw new Error("Wait for the current send to finish before picking a button.");
    if (routeThreadId() !== threadId || !findComposer()) throw new Error("Open the requested conversation in Messenger before picking its Send button.");
    stopPicking?.();
    const banner = document.createElement("div");
    banner.textContent = "FBTerm: click the Send button to select it (this click will NOT send). Esc to cancel.";
    banner.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#172b4d;color:white;padding:14px 20px;border:2px solid #62d5ff;border-radius:8px;font:14px sans-serif;pointer-events:none";
    document.documentElement.append(banner);
    let highlighted;
    let oldOutline;
    const restoreHighlight = () => {
      if (highlighted) {
        if (oldOutline) highlighted.style.setProperty("outline", oldOutline.value, oldOutline.priority);
        else highlighted.style.removeProperty("outline");
      }
      highlighted = undefined;
    };
    const candidate = event => event.target instanceof Element
      ? event.target.closest('button, [role="button"], input[type="submit"]') : undefined;
    const move = event => {
      const button = candidate(event);
      if (button === highlighted) return;
      restoreHighlight();
      if (button) {
        highlighted = button;
        oldOutline = { value: button.style.getPropertyValue("outline"), priority: button.style.getPropertyPriority("outline") };
        button.style.setProperty("outline", "3px solid #62d5ff", "important");
      }
    };
    const block = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    const click = event => {
      block(event);
      if (routeThreadId() !== threadId) { cancel("Button selection cancelled: the conversation changed."); return; }
      const button = candidate(event);
      const root = findComposer()?.closest('[role="main"]');
      if (!button || !root?.contains(button) || !visible(button)) {
        emit("notice", { message: "Click a button inside the conversation, or press Esc to cancel." });
        return;
      }
      let scope = findComposer().parentElement;
      let scopeDepth = 0;
      while (scope && !scope.contains(button)) { scope = scope.parentElement; scopeDepth++; }
      pickedSendButton = { element: button, threadId, scopeDepth, ...buttonIdentity(button) };
      stopPicking();
      emit("notice", { message: "Send button selected for this conversation. Nothing was sent. Matching icons (or labels if no SVG icon exists) will be found automatically after Messenger re-renders. Return to the terminal and use send <text>. Pick again after a page reload or if its identity changes." });
    };
    const cancel = message => { stopPicking(); emit("notice", { message }); };
    const keydown = event => {
      // Prevent Enter/Space from submitting while the selection mode is active.
      block(event);
      if (event.key === "Escape") cancel("Send button selection cancelled.");
    };
    const blockedEvents = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick"];
    stopPicking = () => {
      clearTimeout(timer);
      restoreHighlight();
      banner.remove();
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", keydown, true);
      for (const type of blockedEvents) window.removeEventListener(type, block, true);
      stopPicking = undefined;
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", keydown, true);
    for (const type of blockedEvents) window.addEventListener(type, block, true);
    const timer = setTimeout(() => cancel("Send button selection timed out. Run pick-send to try again."), 60_000);
    emit("notice", { message: "Switch to the Messenger tab and click its Send button. This selection click will NOT send a message. Press Esc to cancel." });
  }

  async function clickSend(threadId, text, onAttempt) {
    // Wait briefly for the composer to enable/render Send, but never retry a
    // click. A retry after clicking could submit the same message twice.
    const deadline = Date.now() + 1_000;
    const manual = pickedSendButton?.threadId === threadId;
    while (true) {
      if (routeThreadId() !== threadId) throw new Error("Conversation changed before sending; message was not sent.");
      const composer = findComposer();
      const root = composer?.closest('[role="main"]');
      if (composer && normalizeText(composerText(composer)) !== normalizeText(text)) throw new Error("Draft changed before sending; nothing was clicked.");
      let send;
      if (root) {
        if (manual) send = resolvePickedButton(root);
        else {
          const matches = [...root.querySelectorAll(buttonSelector)].filter(button => visible(button) && isSendButton(button));
          if (matches.length > 1) throw new Error("Multiple Send buttons found. Run pick-send to select the intended one; nothing was clicked.");
          send = matches[0];
        }
      }
      if (send && !send.hasAttribute("disabled") && send.getAttribute("aria-disabled") !== "true") {
        // Calling a DOM action can throw after its side effects. From this
        // point on, an exception must remain uncertain rather than "failed".
        onAttempt();
        send.click();
        return;
      }
      if (Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(manual
      ? "Selected Send button could not be matched uniquely to an enabled button. Run pick-send again; nothing was clicked."
      : "Could not find an enabled Messenger Send button. Run pick-send to select it manually; message was not sent.");
  }

  for (const type of ["beforeinput", "input"]) document.addEventListener(type, event => {
    if (!traceEnabled || !(event.target instanceof Element)) return;
    const composer = event.target.closest('[contenteditable="true"][role="textbox"], textarea[aria-label]');
    if (!composer?.closest('[role="main"]')) return;
    trace(`compose.${type}`, { inputType: event.inputType, trusted: event.isTrusted, dataLength: event.data?.length ?? 0, ...composerDiagnostic(composer) });
  }, true);

  chrome.runtime.onMessage.addListener((command) => {
    if (!command || typeof command.type !== "string") return;
    if (command.type === "set_trace") {
      traceEnabled = command.enabled === true;
      for (const state of identityStates.values()) state.traceKey = "";
      emit("notice", { message: `Trace ${traceEnabled ? "enabled" : "disabled"}. Trace includes only IDs (hashed), lengths and editor state, not message text.` });
      if (traceEnabled) scan();
      return;
    }
    if (command.type === "pick_send_button") {
      try { startPicking(command.threadId); }
      catch (error) { emit("notice", { message: error.message }); }
      return;
    }
    if (command.type === "refresh") {
      lastSnapshotKey = "";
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
    if (command.type === "send_message" || command.type === "draft_message") {
      void (async () => {
        const { requestId, threadId, text } = command;
        const draftOnly = command.type === "draft_message";
        const reportError = (error, clicked = false) => {
          const message = error instanceof Error ? error.message : String(error);
          if (draftOnly) emit("notice", { message: `Draft failed: ${message}` });
          else emit("send_result", { requestId, threadId, status: clicked ? "unknown" : "failed", error: message });
        };
        if (sendInProgress || stopPicking) {
          reportError("Another send or button selection is in progress. Finish it first.");
          return;
        }
        sendInProgress = true;
        let clicked = false;
        try {
          if ((!draftOnly && typeof requestId !== "string") || typeof threadId !== "string" || typeof text !== "string" || !text.trim() || text.length > 10_000) throw new Error("Invalid message request.");
          if (routeThreadId() !== threadId) {
            openThread(threadId);
            await waitForThread(threadId);
          }
          trace("compose.start", { expectedLength: text.length, draftOnly });
          await readyComposer(threadId, text);
          // Resolve again immediately before the single edit: a render can
          // replace the editor between the preparation promise and this task.
          const composer = checkedComposer(threadId, text);
          trace("compose.insert", { ...composerDiagnostic(composer), reused: normalizeText(composerText(composer)) === normalizeText(text) });
          enterText(composer, text);
          await new Promise(resolve => setTimeout(resolve, 150));
          // Messenger can replace the editable node while processing input.
          // Verify the live composer, not a stale reference to the old node.
          if (routeThreadId() !== threadId) throw new Error("Conversation changed while composing; nothing was clicked.");
          const liveComposer = findComposer();
          if (!liveComposer) throw new Error("Messenger replaced or removed the composer; nothing was clicked.");
          const filled = composerText(liveComposer);
          trace("compose.verify", { ...composerDiagnostic(liveComposer), sameNode: composer === liveComposer, expectedLength: text.length, actualLength: filled.length });
          if (normalizeText(filled) !== normalizeText(text)) {
            throw new Error(`Messenger did not accept the message text (expected ${text.length} characters, found ${filled.length}; innerText=${liveComposer.innerText?.length ?? 0}, textContent=${liveComposer.textContent?.length ?? 0}, paragraphs=${liveComposer.querySelectorAll("p").length}); nothing was clicked. Inspect and clear the draft before retrying.`);
          }
          if (draftOnly) {
            emit("notice", { message: "Draft ready. Nothing was clicked or sent. Review the text in Messenger, then click Send yourself." });
            return;
          }
          const previousIds = new Set(collectMessages(threadId).map(message => message.id));
          lastSendAttempt = { threadId, text: normalizeText(text), previousIds, expiresAt: Date.now() + 8_000 };
          trace("send.click-requested");
          await clickSend(threadId, text, () => { clicked = true; });
          trace("send.clicked");
          const status = await waitForSentMessage(threadId, text, previousIds);
          trace("send.result", { status });
          emit("send_result", status !== "unknown"
            ? { requestId, threadId, status }
            : { requestId, threadId, status: "unknown", error: "Could not verify a new outgoing message in the DOM after clicking Send. Check Messenger before retrying; this does not mean sending failed." });
          scheduleScan();
        } catch (error) {
          if (!clicked) lastSendAttempt = undefined;
          trace("send.error", { clicked, composer: composerDiagnostic(findComposer()) });
          reportError(error, clicked);
        } finally {
          sendInProgress = false;
        }
      })();
    }
  });
})();
