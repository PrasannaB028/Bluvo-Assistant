const BACKEND       = "http://127.0.0.1:8000";
const SCAN_WAIT_NAV = 10000;
const SCAN_WAIT_NOW = 2000;

let pageData    = null;
let chatHistory = [];
let isStreaming  = false;
let isScanning   = false;
let currentUrl   = null;
let scanTimer    = null;
let healthOk     = false;
let userName     = "";

// DOM refs
const messagesEl    = document.getElementById("messages");
const inputEl       = document.getElementById("input");
const sendBtn       = document.getElementById("send-btn");
const statusDot     = document.getElementById("status-dot");
const contextLabel  = document.getElementById("context-label");
const suggestionsEl = document.getElementById("suggestions");
const loadingBar    = document.getElementById("loading-bar");   // legacy (hidden via CSS)
const loadingFill   = document.getElementById("loading-fill");  // new scan-bar-fill
const loadingText   = document.getElementById("loading-text");  // legacy
const inputHint     = document.getElementById("input-hint");
const rescanBtn     = document.getElementById("rescan-btn");
const scanOverlay   = document.getElementById("scan-overlay");
const scanLabel     = document.getElementById("scan-label");

// Style injection placeholder (styling handled in sidepanel.css)
const geminiStyle = document.createElement("style");
geminiStyle.textContent = ``;

const DEFAULT_CHIPS = [
  "Summarize this dashboard",
  "What needs my attention today?",
  "Show key operational metrics",
];

const ACTION_RE     = /\b(set date|filter by|show last|past \d+|last \d+ days?|this month|last month|current month|click|export|next page|previous page|change date|apply filter|today only)\b/i;
const HISTORICAL_RE = /\b(compare|yesterday|last week|previous|last month|before|trend|over time|changed|grown|dropped|decline|increase|how does|vs\.?|versus)\b/i;

// ── Health check ──────────────────────────────────────────
async function checkHealth() {
  try {
    const res = await fetch(`${BACKEND}/api/health`, { signal: AbortSignal.timeout(4000) });
    healthOk = res.ok;
    statusDot.className = res.ok ? "status-dot online" : "status-dot offline";
    statusDot.title = res.ok ? "Backend online" : "Backend offline";
  } catch {
    healthOk = false;
    statusDot.className = "status-dot offline";
    statusDot.title = "Backend offline — run start.bat first";
  }
}

// ── Chip helpers ──────────────────────────────────────────
function renderChips(chips) {
  suggestionsEl.innerHTML = "";
  (chips || DEFAULT_CHIPS).forEach((text) => {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = text;
    btn.addEventListener("click", () => sendMessage(text));
    suggestionsEl.appendChild(btn);
  });
}

async function fetchAndUpdateChips(data) {
  // Show defaults immediately, then replace with LLM suggestions
  renderChips(DEFAULT_CHIPS);
  suggestionsEl.classList.remove("hidden");

  try {
    const res = await fetch(`${BACKEND}/api/suggestions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page_data: data }),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return;
    const { suggestions } = await res.json();
    if (suggestions?.length) {
      renderChips(suggestions);
    }
  } catch {}
}

// ── UI helpers ────────────────────────────────────────────
function setInputReady(ready) {
  inputEl.disabled = !ready;
  sendBtn.disabled = !ready;
  if (ready) {
    inputEl.placeholder = "Ask about this page…";
    inputHint.textContent = "Enter to send · Shift+Enter for new line";
    inputHint.className = "input-hint ready";
  } else {
    inputEl.placeholder = "Scanning page…";
    inputHint.textContent = "Scanning…";
    inputHint.className = "input-hint";
    suggestionsEl.classList.add("hidden");
  }
}

function showLoadingBar(pct, text) {
  // Show the new animated scan overlay
  scanOverlay.classList.remove("hidden");
  if (loadingFill)  loadingFill.style.width  = pct + "%";
  if (scanLabel)    scanLabel.textContent     = text;
  // hide the messages area while scanning so the overlay fills the space
  messagesEl.style.display = "none";
}

function hideLoadingBar() {
  if (loadingFill) loadingFill.style.width = "100%";
  setTimeout(() => {
    scanOverlay.classList.add("hidden");
    if (loadingFill) loadingFill.style.width = "0%";
    messagesEl.style.display = "";
  }, 500);
}

function setContextLabel(state, text) {
  contextLabel.textContent = text;
  contextLabel.className = `context-label ${state}`;
}

function cancelScan() {
  if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
}

// ── Reset chat ────────────────────────────────────────────
function resetChat(url, title) {
  pageData      = null;
  chatHistory   = [];
  messagesEl.innerHTML = "";
  currentUrl    = url;
  isScanning    = false;   // unlock any stale scan lock on reset
  setInputReady(false);
  rescanBtn.disabled = true;
  suggestionsEl.classList.add("hidden");
}

function safePathname(url) {
  try { return new URL(url).pathname; } catch { return url; }
}

/**
 * Converts a URL into a human-readable page name.
 * https://admin.bluvo.in/admin/fastag-dashboard → "Fastag Dashboard"
 * https://admin.bluvo.in/admin/users/list      → "Users List"
 * Falls back to hostname if path is just "/"
 */
function pageNameFromUrl(url) {
  try {
    const { pathname, hostname } = new URL(url);
    const segments = pathname.split("/").filter(Boolean);
    if (!segments.length) return hostname;
    // Use the last segment (most specific)
    const slug = segments[segments.length - 1];
    // kebab-case / snake_case → Title Case
    return slug
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return "Dashboard";
  }
}

// ── Scan flow ─────────────────────────────────────────────
function scanPage(url, title, waitMs) {
  cancelScan();
  resetChat(url, title);
  setContextLabel("loading", "Scanning…");
  rescanBtn.disabled = true;

  const isLong = waitMs >= 8000;
  const steps = isLong
    ? [
        { pct: 10, text: "Waiting for page data…",  delay: 0 },
        { pct: 35, text: "Checking content…",        delay: Math.round(waitMs * 0.3) },
        { pct: 65, text: "Almost ready…",            delay: Math.round(waitMs * 0.6) },
        { pct: 85, text: "Extracting dashboard…",    delay: Math.round(waitMs * 0.85) },
      ]
    : [
        { pct: 20, text: "Scanning page…",           delay: 0 },
        { pct: 70, text: "Extracting data…",         delay: Math.round(waitMs * 0.5) },
      ];

  steps.forEach(({ pct, text, delay }) => { setTimeout(() => showLoadingBar(pct, text), delay); });

  scanTimer = setTimeout(() => {
    scanTimer = null;
    showLoadingBar(95, "Extracting…");
    doExtract(url);
  }, waitMs);
}

async function doExtract(url) {
  if (isScanning) return;   // prevent concurrent/duplicate extractions
  isScanning = true;
  try {
    const response = await new Promise((resolve) =>
      chrome.runtime.sendMessage({ type: "GET_PAGE_DATA" }, resolve)
    );

    const data = response?.data;

    // Capture user name if found
    if (data?.user_name) userName = data.user_name;

    const hasData = data && (
      data.page_title ||
      (data.metrics?.length > 0) ||
      (data.tables?.length > 0)
    );

    if (hasData) {
      pageData = data;
      const mCount = data.metrics?.length || 0;
      const tCount = data.tables?.length  || 0;
      const cCount = data.charts?.length  || 0;
      const parts  = [
        mCount && `${mCount} metrics`,
        tCount && `${tCount} tables`,
        cCount && `${cCount} charts`,
      ].filter(Boolean);

      // Always derive display name from URL — page <title> tags are often wrong/blank
      const displayName = pageNameFromUrl(url);

      setContextLabel("active", displayName);
      hideLoadingBar();
      setInputReady(true);
      rescanBtn.disabled = false;

      saveSnapshot(data);
      ingestData(data);   // ← print to terminal + save temp/page_data.json
      appendReadyNotice(displayName, parts.join(", "));

      // Fetch context-aware chips in background (replaces defaults when ready)
      fetchAndUpdateChips(data);

    } else {
      setContextLabel("empty", pageNameFromUrl(url) + " — no data");
      hideLoadingBar();
      setInputReady(true);
      rescanBtn.disabled = false;
      appendNoDataNotice();
      renderChips(DEFAULT_CHIPS);
      suggestionsEl.classList.remove("hidden");
    }
  } catch {
    setContextLabel("empty", "Scan failed");
    hideLoadingBar();
    setInputReady(true);
    rescanBtn.disabled = false;
  } finally {
    isScanning = false;
  }
}

// ── Messages ──────────────────────────────────────────────
function appendReadyNotice(title, info) {
  // Remove any duplicate ready notices + static welcome placeholder
  messagesEl.querySelectorAll(".ready-notice").forEach(el => el.remove());
  document.getElementById("welcome")?.remove();

  const greeting = userName ? `Hello, ${userName}!` : "Hello!";
  const div = document.createElement("div");
  div.className = "message assistant ready-notice";
  // Build glowing badge pills from the info string ("26 metrics, 2 tables")
  const badgeHtml = info
    ? info.split(",").map(s => s.trim()).filter(Boolean)
        .map(s => `<span class="metric-badge">${escapeHtml(s)}</span>`).join(" ")
    : "";

  div.innerHTML = `
    <div class="ready-greeting">${escapeHtml(greeting)}</div>
    <div class="ready-sub">
      I've scanned <strong>${escapeHtml(title)}</strong>${badgeHtml ? " &mdash; " + badgeHtml : ""}.<br>
      How can I help you today?
    </div>
  `;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function appendNoDataNotice() {
  messagesEl.querySelectorAll(".ready-notice").forEach(el => el.remove());
  document.getElementById("welcome")?.remove();
  const div = document.createElement("div");
  div.className = "message assistant ready-notice";
  div.innerHTML = `
    <div class="ready-greeting">Hello!</div>
    <div class="ready-sub">
      No structured data found on this page.<br>
      You can still ask me questions — or click <strong>Rescan ↻</strong> after the page fully loads.
    </div>`;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// ── Snapshot helpers ──────────────────────────────────────
function saveSnapshot(data) {
  if (!data?.url) return;
  fetch(`${BACKEND}/api/snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: data.url, page_data: data }),
  }).catch(() => {});
}

// ── Ingest — send full data to backend for terminal print + temp file ──
function ingestData(data) {
  if (!data) return;
  fetch(`${BACKEND}/api/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }).catch(() => {});
}

async function fetchSnapshots(url) {
  try {
    const res = await fetch(`${BACKEND}/api/snapshots?url=${encodeURIComponent(url)}`);
    if (!res.ok) return [];
    const { snapshots } = await res.json();
    return snapshots || [];
  } catch { return []; }
}

// ── Page change listeners ─────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "PAGE_CHANGED" || msg.type === "TAB_CHANGED") {
    const url   = msg.url || msg.data?.url || "";
    const title = msg.data?.page_title || "";
    // Only trigger if URL actually changed — prevents double-scan on first load
    if (url && url !== currentUrl && !isScanning) {
      scanPage(url, title, SCAN_WAIT_NAV);
    }
  }
});

// ── Rescan button ─────────────────────────────────────────
rescanBtn.addEventListener("click", () => {
  if (!currentUrl) return;
  scanPage(currentUrl, "", SCAN_WAIT_NOW);
});

// ── Send message ──────────────────────────────────────────
async function sendMessage(question) {
  if (isStreaming || !question.trim()) return;
  suggestionsEl.classList.add("hidden");
  inputEl.value = "";
  autoResize();
  if (ACTION_RE.test(question)) {
    await handleAction(question);
  } else {
    await doChat(question);
  }
}

// ── Action flow ───────────────────────────────────────────
async function handleAction(question) {
  isStreaming = true;
  sendBtn.disabled = true;
  appendMessage("user", question);
  const actionEl = appendActionBubble("Detecting action…");

  try {
    const res = await fetch(`${BACKEND}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, page_data: pageData || undefined }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { action_data, description } = await res.json();

    if (!action_data || action_data.action === "none") {
      actionEl.remove();
      isStreaming = false;
      sendBtn.disabled = false;
      await doChat(question);
      return;
    }

    updateActionBubble(actionEl, description || "Executing…");

    const execResult = await new Promise((resolve) =>
      chrome.runtime.sendMessage({ type: "EXECUTE_ACTION", action: action_data }, resolve)
    );

    if (!execResult?.ok) {
      updateActionBubble(actionEl, "Filter not found — answering with current data");
      await new Promise((r) => setTimeout(r, 700));
      actionEl.remove();
      isStreaming = false;
      sendBtn.disabled = false;
      await doChat(question);
      return;
    }

    updateActionBubble(actionEl, "Waiting for page to refresh…");
    await new Promise((r) => setTimeout(r, 2000));
    updateActionBubble(actionEl, "Rescanning…");

    const reScan = await new Promise((resolve) =>
      chrome.runtime.sendMessage({ type: "GET_PAGE_DATA" }, resolve)
    );
    if (reScan?.data) {
      pageData = reScan.data;
      setContextLabel("active", pageNameFromUrl(pageData.url));
    }

    actionEl.remove();
    isStreaming = false;
    sendBtn.disabled = false;
    await doChat(question);
  } catch (e) {
    actionEl.remove();
    appendMessage("assistant", `Error: ${e.message}`);
    isStreaming = false;
    sendBtn.disabled = false;
  }
}

// ── Chat flow ─────────────────────────────────────────────
async function doChat(question) {
  isStreaming = true;
  sendBtn.disabled = true;

  const lastUser = messagesEl.querySelector(".message.user:last-of-type .bubble");
  if (!lastUser || lastUser.textContent.trim() !== question.trim()) {
    appendMessage("user", question);
  }

  let currentStep = "Generating response...";
  const typingEl = appendTyping(currentStep);
  const startTime = Date.now();
  const timerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    // After 8s with no response, show a cold-start hint
    if (elapsed === 8) {
      currentStep = "Starting up GPU (cold start ~40s)…";
    } else if (elapsed === 30) {
      currentStep = "Almost ready, loading model…";
    }
    const timeStr = ` (${elapsed}s)`;
    updateTyping(typingEl, currentStep + timeStr);
  }, 1000);

  let snapshots = [];
  if (HISTORICAL_RE.test(question) && pageData?.url) {
    currentStep = "Fetching historical data...";
    snapshots = await fetchSnapshots(pageData.url);
  }

  currentStep = "Generating response...";
  try {
    const res = await fetch(`${BACKEND}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question,
        page_data: pageData || undefined,
        history: chatHistory.slice(-10),
        snapshots,
      }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    typingEl.remove();
    const msgEl  = appendMessage("assistant", "");
    const bubble = msgEl.querySelector(".bubble");

    let full    = "";
    const reader  = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer    = "";
    let firstChunk = true;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstChunk) {
        clearInterval(timerInterval);
        firstChunk = false;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const payload = line.slice(6).trim();
        if (payload === "[DONE]") break;
        try {
          const chunk = JSON.parse(payload);
          full += chunk.text || "";
          bubble.innerHTML = renderMarkdown(full) + '<span class="stream-cursor"></span>';
          messagesEl.scrollTop = messagesEl.scrollHeight;
        } catch {}
      }
    }

    // Remove cursor when stream is done
    bubble.innerHTML = renderMarkdown(full);
    messagesEl.scrollTop = messagesEl.scrollHeight;

    chatHistory.push({ role: "user", content: question });
    chatHistory.push({ role: "assistant", content: full });

  } catch (e) {
    typingEl?.remove();
    const hint = !healthOk ? " Make sure the backend is running (start.bat)." : "";
    appendMessage("assistant", `Error: ${e.message}.${hint}`);
  } finally {
    isStreaming = false;
    sendBtn.disabled = false;
    clearInterval(timerInterval);
  }
}

// ── DOM helpers ───────────────────────────────────────────
function appendMessage(role, text) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  const label = role === "user" ? "You" : "Bluvo AI";
  div.innerHTML = `
    <span class="msg-label">${label}</span>
    <div class="bubble">${role === "user" ? escapeHtml(text) : renderMarkdown(text)}</div>
  `;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function appendTyping(text = "Thinking...") {
  const div = document.createElement("div");
  div.className = "message assistant";
  div.innerHTML = `
    <span class="msg-label">Bluvo AI</span>
    <div class="bubble typing-bubble">
      <span class="typing-label">${text}</span>
      <div class="typing-dots"><span></span><span></span><span></span></div>
    </div>
  `;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function updateTyping(el, text) {
  const label = el.querySelector(".typing-label");
  if (label) label.textContent = text;
}

function appendActionBubble(text) {
  const div = document.createElement("div");
  div.className = "message assistant";
  div.innerHTML = `
    <span class="msg-label">Action</span>
    <div class="action-bubble">
      <div class="action-spinner"></div>
      <span class="action-text">${escapeHtml(text)}</span>
    </div>
  `;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

function updateActionBubble(el, text) {
  const span = el.querySelector(".action-text");
  if (span) span.textContent = text;
}

// ── Markdown renderer ─────────────────────────────────────
function renderMarkdown(text) {
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  // Split into lines for line-level processing before escaping
  const lines = text.split("\n");
  const processed = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();

    // Emoji section headers: 🚨 **Title** or 📋 **Title** — rest
    const sectionMatch = line.match(/^([\u{1F300}-\u{1FFFF}\u{2600}-\u{27BF}🚨📋📈⚠️✅❌🔴🟡🟢]+)\s*\*\*(.+?)\*\*(.*?)$/u);
    if (sectionMatch) {
      const rest = sectionMatch[3] ? ` <span style="font-weight:400;color:var(--text-2)">${esc(sectionMatch[3])}</span>` : "";
      processed.push(`<div class="section-header">${sectionMatch[1]} <strong>${esc(sectionMatch[2])}</strong>${rest}</div>`);
      continue;
    }

    // ATX headings
    const hMatch = line.match(/^#{1,3} (.+)$/);
    if (hMatch) { processed.push(`<h4>${esc(hMatch[1])}</h4>`); continue; }

    // Numbered list item
    const numMatch = line.match(/^(\d+)\.\s+(.+)$/);
    if (numMatch) { processed.push(`<li data-n="${numMatch[1]}">${inlineFormat(numMatch[2])}</li>`); continue; }

    // Bullet list item
    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) { processed.push(`<li>${inlineFormat(bulletMatch[1])}</li>`); continue; }

    // CTA closing line
    if (/which (of these|area)/i.test(line) && line.length < 120) {
      processed.push(`<div class="cta-line">${inlineFormat(line)}</div>`);
      continue;
    }

    // Empty line → paragraph break
    if (!line) { processed.push("__BREAK__"); continue; }

    // Regular line
    processed.push(inlineFormat(line));
  }

  // Join, wrap list items, handle breaks
  let html = processed.join("\n");

  // Wrap consecutive <li> in <ul>
  html = html.replace(/(<li[\s\S]*?<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);

  // Handle paragraph breaks
  const paras = html.split("__BREAK__").map(s => s.trim()).filter(Boolean);
  html = paras.map(p => {
    if (p.startsWith("<") ) return p;
    return `<p>${p.replace(/\n/g, "<br>")}</p>`;
  }).join("");

  return html || text;
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inlineFormat(s) {
  // Extract markdown links BEFORE escaping so URLs aren't mangled
  const extracted = [];
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, linkText, url) => {
    extracted.push({ text: linkText, url });
    return `\x00${extracted.length - 1}\x00`;
  });

  // Escape HTML
  s = esc(s);

  // Restore links as styled anchor tags
  s = s.replace(/\x00(\d+)\x00/g, (_, i) => {
    const { text, url } = extracted[+i];
    return `<a href="${url}" target="_blank" rel="noopener" class="ai-link">${esc(text)}</a>`;
  });

  return s
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function escapeHtml(text) { return esc(text); }

function autoResize() {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 110) + "px";
}

// ── Event listeners ───────────────────────────────────────
sendBtn.addEventListener("click", () => sendMessage(inputEl.value.trim()));
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(inputEl.value.trim()); }
});
inputEl.addEventListener("input", autoResize);

// ── Init ──────────────────────────────────────────────────
(async () => {
  document.head.appendChild(geminiStyle);

  await checkHealth();
  setInterval(checkHealth, 20000);

  const tabs = await new Promise((r) =>
    chrome.tabs.query({ active: true, currentWindow: true }, r)
  );
  const tab = tabs[0];
  if (tab?.url?.startsWith("http")) {
    scanPage(tab.url, tab.title || "", SCAN_WAIT_NOW);
  } else {
    setContextLabel("empty", "Navigate to a page");
    rescanBtn.disabled = false;
  }
})();
