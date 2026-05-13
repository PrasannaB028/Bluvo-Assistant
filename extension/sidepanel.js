const BACKEND = "http://127.0.0.1:8000";

let sessionId = null;
let isLoading = false;
let modelInfo = null;
let ftSearchType = "mobile";

const messagesEl = document.getElementById("messages");
const inputEl = document.getElementById("msg-input");
const sendBtn = document.getElementById("send-btn");
const statusDot = document.getElementById("status-dot");
const pageBar = document.getElementById("page-bar");
const scanBtn = document.getElementById("scan-btn");
const sessionsPanel = document.getElementById("sessions-panel");
const siteDateEl = document.getElementById("site-date-display");

document.addEventListener("DOMContentLoaded", async () => {
  setWelcome();
  await checkBackend();
  await updatePageBar();
  await restoreSession();
  await loadSessions();

  document.querySelectorAll(".tab-btn").forEach(btn =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

  sendBtn.addEventListener("click", handleSend);
  inputEl.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); }
  });
  inputEl.addEventListener("input", () => {
    inputEl.style.height = "auto";
    inputEl.style.height = Math.min(inputEl.scrollHeight, 100) + "px";
  });

  scanBtn.addEventListener("click", handleScan);
  document.getElementById("new-session-btn").addEventListener("click", startNewSession);

  // FASTag tab
  document.querySelectorAll(".ft-type-btn").forEach(btn =>
    btn.addEventListener("click", () => {
      document.querySelectorAll(".ft-type-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      ftSearchType = btn.dataset.type;
      document.getElementById("ft-input").placeholder =
        ftSearchType === "mobile" ? "Enter 10-digit mobile number..." : "Enter customer ID...";
    })
  );
  document.getElementById("ft-search-btn").addEventListener("click", handleFastagSearch);
  document.getElementById("ft-input").addEventListener("keydown", e => {
    if (e.key === "Enter") handleFastagSearch();
  });

  chrome.tabs.onActivated.addListener(updatePageBar);
  chrome.tabs.onUpdated.addListener((_, info) => {
    if (info.status === "complete") updatePageBar();
  });
});

// ── Markdown renderer ─────────────────────────────────────────────────────────
function renderMarkdown(raw) {
  let t = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // Headers → bold
  t = t.replace(/^#{1,3} (.+)$/gm, "<strong>$1</strong>");
  // Bold
  t = t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // Italic (don't match **)
  t = t.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  // Inline code
  t = t.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // Unordered list items
  t = t.replace(/^[-•*] (.+)$/gm, "• $1");
  // Paragraph breaks
  t = t.replace(/\n\n/g, "<br><br>");
  // Single line breaks
  t = t.replace(/\n/g, "<br>");

  return t;
}

// ── Startup ───────────────────────────────────────────────────────────────────
function setWelcome() {
  const el = document.getElementById("welcome-text");
  if (!el) return;
  el.innerHTML =
    "Hi! I'm your <strong>Bluvo admin assistant</strong>.<br><br>" +
    "I browse the entire Bluvo panel for you — dashboard, tickets, FASTag reports, wallets, KYV, and more — then give you a direct, human briefing.<br><br>" +
    "<strong>What I can do:</strong><br>" +
    "• <em>Overview:</em> \"What's pending today?\" → I visit dashboard + tickets + FASTag and summarise everything<br>" +
    "• <em>Task briefing:</em> \"Which tasks should I do first?\" → I rank by urgency, age, and count with reasoning<br>" +
    "• <em>FASTag lookup:</em> \"Find customer 9876543210\" → I search and pull full record + KYV status<br>" +
    "• <em>Date awareness:</em> I flag overdue items, things due today, and expiring soon<br>" +
    "• <em>Any Bluvo page:</em> Tickets, wallet, SBI requests, tag stock, commissions, RC generation<br><br>" +
    "<strong>Try asking:</strong><br>" +
    "• What are today's pending tasks?<br>" +
    "• Show me rejected tickets this week<br>" +
    "• Find FASTag for mobile 9876543210<br>" +
    "• How many activations are pending?<br>" +
    "• Give me a full dashboard summary<br><br>" +
    "Just type and press Enter.";
}

async function checkBackend() {
  try {
    const r = await fetch(`${BACKEND}/api/health`, { signal: AbortSignal.timeout(3000) });
    modelInfo = r.ok ? await r.json() : null;
    statusDot.className = r.ok ? "online" : "";
  } catch {
    statusDot.className = "";
  }
}

async function updatePageBar() {
  const tab = await bg("GET_CURRENT_TAB");
  if (!tab) return;
  const isWeb = tab.url && (tab.url.startsWith("http://") || tab.url.startsWith("https://"));
  pageBar.textContent = isWeb ? tab.url : "Open a web page to use the assistant";
  pageBar.style.color = isWeb ? "#475569" : "#7f1d1d";

  if (isWeb) {
    const data = await bg("INJECT_EXTRACT", { tabId: tab.tabId });
    if (data?.site_date) {
      siteDateEl.textContent = data.site_date + (data.site_time ? `  ${data.site_time}` : "");
    } else {
      siteDateEl.textContent = "";
    }
  } else {
    siteDateEl.textContent = "";
  }
}

async function extractCurrentPage() {
  const tab = await bg("GET_CURRENT_TAB");
  if (!tab?.url?.startsWith("http")) return null;
  return await bg("INJECT_EXTRACT", { tabId: tab.tabId });
}

async function captureScreenshot(tabId) {
  try {
    const res = await bg("CAPTURE_SCREENSHOT", { tabId, quality: 55 });
    return res?.b64 || null;
  } catch {
    return null;
  }
}

// ── Scan button ───────────────────────────────────────────────────────────────
async function handleScan() {
  scanBtn.disabled = true;
  scanBtn.textContent = "Reading page...";
  const data = await extractCurrentPage();
  scanBtn.disabled = false;
  scanBtn.textContent = "Scan Current Page";

  if (!data || data.error) {
    appendMsg("assistant", "Could not read this page. Try refreshing it.");
    return;
  }

  const rows = (data.tables || []).reduce((s, t) => s + (t.rows?.length || 0), 0);
  const dateInfo = [data.site_date, data.site_time].filter(Boolean).join("  ");
  appendMsg(
    "assistant",
    `**${data.title}**\n${data.url}` +
      (dateInfo ? `\nDate on page: ${dateInfo}` : "") +
      `\n\n- ${data.tables?.length || 0} table(s), ${rows} rows` +
      `\n- ${Object.keys(data.metrics || {}).length} metric cards` +
      `\n- ${(data.text?.length || 0).toLocaleString()} characters` +
      (data.errors?.length ? `\n- ${data.errors.length} error(s) on page` : "") +
      `\n\nAsk me anything about this page.`
  );
}

// ── Send / agent ──────────────────────────────────────────────────────────────
async function handleSend() {
  const text = inputEl.value.trim();
  if (!text || isLoading) return;
  inputEl.value = "";
  inputEl.style.height = "auto";
  clearQuickActions();
  appendMsg("user", text);
  await runAgent(text);
}

async function runAgent(query) {
  setLoading(true);
  const tab = await bg("GET_CURRENT_TAB");
  const tabId = tab?.tabId;
  const trace = [];
  const observations = [];
  const maxSteps = 12;
  let lastScreenshot = null;

  try {
    for (let stepNo = 1; stepNo <= maxSteps; stepNo++) {
      step(`Step ${stepNo}/${maxSteps} — reading page…`);
      const pageActions = await bg("GET_PAGE_ACTIONS", { tabId }) || {};
      const currentTab = await bg("GET_CURRENT_TAB");
      const currentUrl = pageActions.url || currentTab?.url || "";
      const pageData = await bg("INJECT_EXTRACT", { tabId });

      if (!pageData || pageData.error) {
        clearStepLogs();
        appendMsg("assistant", "Could not read the page. Please refresh and try again.");
        setLoading(false);
        return;
      }

      rememberObservation(observations, pageData);
      updateSiteDate(pageData);

      // Capture screenshot for visual context
      lastScreenshot = await captureScreenshot(tabId);

      const rows = (pageData.tables || []).reduce((s, t) => s + (t.rows?.length || 0), 0);
      step(`Found: ${pageData.tables?.length || 0} table(s), ${rows} rows, ${Object.keys(pageData.metrics || {}).length} metrics`);
      step("Thinking…");

      const decisionRes = await fetchWithRetry(`${BACKEND}/api/agent-step`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          current_url: currentUrl,
          page_data: pageData,
          page_actions: pageActions,
          trace,
          step_no: stepNo,
          screenshot: lastScreenshot,
        }),
      });

      if (!decisionRes.ok) throw new Error(`agent-step failed: ${await decisionRes.text()}`);
      const decision = await decisionRes.json();
      if (decision.reason) step(decision.reason);

      if (decision.kind === "finish") {
        clearStepLogs();
        await streamFinalAnswer(query, observations, lastScreenshot);
        setLoading(false);
        return;
      }

      if (decision.kind !== "action" || !decision.action?.type) {
        clearStepLogs();
        appendMsg("assistant", "Could not decide a safe next step. Try rephrasing your question.");
        setLoading(false);
        return;
      }

      const result = await executeAgentAction(tabId, decision.action, currentUrl);
      trace.push({ step: stepNo, url: currentUrl, action: decision.action, result });
      if (!result?.ok) step(`Action note: ${result?.error || "unknown"}`);

      // Smart wait based on action type
      if (decision.action.type === "navigate") {
        step("Waiting for page to load…");
        await waitForStable(tabId);
      } else if (isSearchAction(decision.action)) {
        step("Waiting for search results…");
        await waitForResults(tabId);
      } else {
        await sleep(postActionDelay(decision.action));
      }
    }

    clearStepLogs();
    step("Reached step limit — answering from collected data.");
    await streamFinalAnswer(query, observations, lastScreenshot);
  } catch (e) {
    clearStepLogs();
    appendMsg("assistant", "Error: " + e.message);
  }

  setLoading(false);
}

// Returns true if this action is a Search/Submit click
function isSearchAction(action) {
  if (action.type !== "click_text") return false;
  return ["search", "find", "go", "apply", "submit", "filter"].includes((action.text || "").toLowerCase());
}

// After clicking Search, poll until table row count stabilises (results loaded)
async function waitForResults(tabId, maxWait = 7000) {
  const start = Date.now();
  let prevRows = -1, stable = 0;
  while (Date.now() - start < maxWait) {
    await sleep(600);
    try {
      const data = await bg("INJECT_EXTRACT", { tabId });
      if (!data || data.error) break;
      const rows = (data.tables || []).reduce((s, t) => s + (t.rows?.length || 0), 0);
      if (rows === prevRows && rows >= 0) {
        stable++;
        if (stable >= 2) break;   // rows stable for 1.2 s — results are in
      } else {
        stable = 0;
      }
      prevRows = rows;
    } catch { break; }
  }
}

// Smart wait: poll until page DOM is stable (replaces fixed navigate delay)
async function waitForStable(tabId, maxWait = 9000) {
  const start = Date.now();
  let prevLen = 0, stable = 0;
  while (Date.now() - start < maxWait) {
    await sleep(500);
    try {
      const res = await bg("WAIT_AND_EXTRACT", { tabId, ms: 0 });
      if (!res || res.error) break;
      const rowCount = (res.tables || []).reduce((s, t) => s + (t.rows?.length || 0), 0);
      const len = (res.text || "").length + rowCount * 50;
      if (Math.abs(len - prevLen) < 60 && len > 100) {
        stable++;
        if (stable >= 2) break;
      } else {
        stable = 0;
      }
      prevLen = len;
    } catch { break; }
  }
}

// ── Agent actions ─────────────────────────────────────────────────────────────
async function executeAgentAction(tabId, action, currentUrl) {
  if (action.label) step(action.label);

  if (action.type === "navigate") {
    let url = action.url;
    if (!url.startsWith("http")) {
      try {
        const origin = new URL(currentUrl).origin;
        url = origin + url;
      } catch {}
    }
    step(`Going to ${url}…`);
    await bg("NAVIGATE", { url, tabId });
    return { ok: true };
  }

  if (action.type === "wait") {
    await sleep(action.ms || 1500);
    return { ok: true };
  }

  if (action.type === "set_date_range") {
    await setDateRange(tabId, action);
    return { ok: true };
  }

  return await bg("EXECUTE_ACTION", { action, tabId });
}

async function setDateRange(tabId, action) {
  const now = new Date();
  const start = new Date(now);
  if (action.months_back) start.setMonth(start.getMonth() - action.months_back);
  if (action.days_back)   start.setDate(start.getDate() - action.days_back);
  const fmt = d => `${String(d.getDate()).padStart(2,"0")}/${String(d.getMonth()+1).padStart(2,"0")}/${d.getFullYear()}`;
  const startStr = fmt(start);
  const endStr   = fmt(now);

  // First open the filter/date panel if a Custom / Range button is visible
  const pa = await bg("GET_PAGE_ACTIONS", { tabId }) || {};
  const btns = pa.buttons || [];
  const rangeBtn = btns.find(b => /custom|range|date filter/i.test(b));
  if (rangeBtn) {
    await bg("EXECUTE_ACTION", { tabId, action: { type: "click_text", text: rangeBtn } });
    await sleep(600);
  }

  // Inject script to fill ALL visible date inputs in order: first = start, second = end
  await bg("SET_DATE_INPUTS", { tabId, startStr, endStr });
  await sleep(400);

  // Click apply/search
  for (const btn of ["Apply", "Search", "Submit", "Go", "Filter"]) {
    const r = await bg("EXECUTE_ACTION", { action: { type: "click_text", text: btn }, tabId });
    if (r?.ok) break;
  }
}

// ── Final answer (SSE stream) ─────────────────────────────────────────────────
async function streamFinalAnswer(query, observations, screenshot = null) {
  const typing = showTyping();
  try {
    const payload = observations.slice(-3).map(slimObservationForAnswer);
    const body = { message: query, session_id: sessionId, page_data: payload };
    if (screenshot) body.screenshot = screenshot;
    const res = await fetchWithRetry(`${BACKEND}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`chat failed: ${await res.text()}`);

    typing.remove();
    const msgEl = appendMsg("assistant", "");
    const bubble = msgEl.querySelector(".bubble");
    let full = "";

    await readSSE(res, (ev, data) => {
      if (ev === "session") { sessionId = data; saveSession(data); }
      if (ev === "error") { bubble.innerHTML = renderMarkdown(JSON.parse(data)); scrollBottom(); }
      if (ev === "token") {
        full += JSON.parse(data);
        bubble.textContent = full;
        scrollBottom();
      }
    });

    // Render markdown after full text is received
    bubble.innerHTML = renderMarkdown(full);
    scrollBottom();
    showQuickActions(full);
  } catch (e) {
    typing.remove();
    appendMsg("assistant", "Error: " + e.message);
  }
}

function slimObservationForAnswer(obs) {
  const clone = JSON.parse(JSON.stringify(obs));
  delete clone._key;
  clone.text = (clone.text || "").slice(0, 4000);
  clone.links = (clone.links || []).slice(0, 10);
  clone.errors = (clone.errors || []).slice(0, 6);
  // Keep all tables fully — detail pages have KYV doc tables, vehicle info, etc.
  clone.tables = (clone.tables || []).slice(0, 10).map(t => ({
    headers: (t.headers || []).slice(0, 40),
    rows: (t.rows || []).slice(0, 50).map(row => {
      const out = {};
      for (const [k, v] of Object.entries(row).slice(0, 40)) out[k] = String(v).slice(0, 200);
      return out;
    }),
  }));
  // Include key-value pairs from detail pages (customer info, vehicle info)
  if (obs.keyValues && Object.keys(obs.keyValues).length > 0) {
    clone.keyValues = obs.keyValues;
  }
  return clone;
}

function rememberObservation(observations, pageData) {
  const copy = JSON.parse(JSON.stringify(pageData));
  // Use URL + table row count + keyValue count as the dedup key so that
  // navigating to a detail page (different URL) always creates a new entry.
  const key = JSON.stringify({
    url: copy.url,
    tableCount: (copy.tables || []).length,
    rowCount: (copy.tables || []).reduce((s, t) => s + (t.rows?.length || 0), 0),
    kvCount: Object.keys(copy.keyValues || {}).length,
    text: (copy.text || "").slice(0, 300),
  });
  const last = observations[observations.length - 1];
  if (!last || last._key !== key) {
    copy._key = key;
    observations.push(copy);
  } else {
    observations[observations.length - 1] = { ...copy, _key: key };
  }
}

function updateSiteDate(pageData) {
  if (pageData.site_date) {
    siteDateEl.textContent = pageData.site_date + (pageData.site_time ? `  ${pageData.site_time}` : "");
  }
}

function postActionDelay(action) {
  if (action.type === "navigate") return 3500;
  if (action.type === "set_date_range") return 3000;
  if (action.type === "wait") return 300;
  if (action.type === "type_text") return 600;
  if (action.type === "click_text") {
    const t = (action.text || "").toLowerCase();
    if (["search", "find", "apply", "submit", "go", "filter"].includes(t)) return 3500;
    return 1500;
  }
  if (action.type === "click_row") return 3000;
  return 2000;
}

// ── Workflow quick-actions ────────────────────────────────────────────────────

// Contextual quick-action button definitions
// Each entry: { label, query, type }
// type: "action" (blue tint) or default (gray)
const QUICK_ACTION_SETS = [
  {
    triggers: ["pending", "approval", "fastag activation", "activate"],
    buttons: [
      { label: "Approve Pending Activations", query: "approve all pending FASTag activations", type: "action" },
      { label: "Show All Pending FASTag", query: "show me all pending FASTag approvals" },
    ],
  },
  {
    triggers: ["ticket", "task", "support", "open", "b2b"],
    buttons: [
      { label: "Show Open Tickets", query: "show me all open and pending tickets" },
      { label: "Close Completed Tasks", query: "close all completed tickets", type: "action" },
    ],
  },
  {
    triggers: ["reject", "rejected", "decline"],
    buttons: [
      { label: "Review Rejected Items", query: "show me all rejected FASTag and ticket items" },
    ],
  },
  {
    triggers: ["wallet", "balance", "recharge"],
    buttons: [
      { label: "Check Wallet Status", query: "show wallet management overview and balances" },
    ],
  },
  {
    triggers: ["commission", "earning", "payout"],
    buttons: [
      { label: "Commission Summary", query: "show commission summary for this month" },
    ],
  },
];

// Always-visible quick-action shortcuts
const PERSISTENT_ACTIONS = [
  { label: "Daily Overview", query: "give me a full dashboard overview for today" },
  { label: "Pending Tasks", query: "what are all the pending tasks and tickets I need to do?" },
  { label: "FASTag Queue", query: "how many FASTag activations are pending approval?" },
];

function showQuickActions(answerText) {
  const panel = document.getElementById("quick-actions");
  const buttonsEl = document.getElementById("qa-buttons");
  buttonsEl.innerHTML = "";

  const lower = (answerText || "").toLowerCase();
  const shown = new Set();

  // Add contextual buttons based on what the answer talked about
  for (const set of QUICK_ACTION_SETS) {
    if (set.triggers.some(t => lower.includes(t))) {
      for (const btn of set.buttons) {
        if (!shown.has(btn.label)) {
          shown.add(btn.label);
          buttonsEl.appendChild(makeQaBtn(btn));
        }
      }
    }
  }

  // Always add persistent shortcuts (skip duplicates)
  for (const btn of PERSISTENT_ACTIONS) {
    if (!shown.has(btn.label)) {
      shown.add(btn.label);
      buttonsEl.appendChild(makeQaBtn(btn));
    }
  }

  panel.style.display = "block";
}

function makeQaBtn({ label, query, type }) {
  const btn = document.createElement("button");
  btn.className = "qa-btn" + (type === "action" ? " qa-action" : "");
  btn.textContent = label;
  btn.addEventListener("click", () => {
    clearQuickActions();
    inputEl.value = "";
    appendMsg("user", query);
    runAgent(query);
  });
  return btn;
}

function clearQuickActions() {
  const panel = document.getElementById("quick-actions");
  if (panel) panel.style.display = "none";
  const btns = document.getElementById("qa-buttons");
  if (btns) btns.innerHTML = "";
}

// ── SSE reader ────────────────────────────────────────────────────────────────
async function readSSE(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop();
    for (const part of parts) {
      let ev = "message", data = "";
      for (const line of part.split("\n")) {
        if (line.startsWith("event: ")) ev = line.slice(7).trim();
        if (line.startsWith("data: ")) data = line.slice(6);
      }
      if (data) onEvent(ev, data);
    }
  }
}

// ── DOM helpers ───────────────────────────────────────────────────────────────
function appendMsg(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  const content = role === "assistant" ? renderMarkdown(text) : escHtml(text);
  div.innerHTML = `<div class="bubble">${content}</div>`;
  messagesEl.appendChild(div);
  scrollBottom();
  return div;
}

function step(text) {
  const div = document.createElement("div");
  div.className = "step-log";
  div.textContent = text;
  messagesEl.appendChild(div);
  scrollBottom();
}

function clearStepLogs() {
  messagesEl.querySelectorAll(".step-log").forEach(el => el.remove());
}

function showTyping() {
  const div = document.createElement("div");
  div.className = "msg assistant";
  div.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;
  messagesEl.appendChild(div);
  scrollBottom();
  return div;
}

function scrollBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function fetchWithRetry(url, options, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, options);
      return res;
    } catch (e) {
      lastErr = e;
      if (i < retries - 1) await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}

function setLoading(value) {
  isLoading = value;
  sendBtn.disabled = value;
  scanBtn.disabled = value;
  const ftBtn = document.getElementById("ft-search-btn");
  if (ftBtn) ftBtn.disabled = value;
}

function escHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

// ── Tabs ──────────────────────────────────────────────────────────────────────
function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach(btn =>
    btn.classList.toggle("active", btn.dataset.tab === tab));
  document.getElementById("chat-tab").style.display = tab === "chat" ? "flex" : "none";
  document.getElementById("fastag-tab").style.display = tab === "fastag" ? "flex" : "none";
  document.getElementById("sessions-tab").style.display = tab === "sessions" ? "flex" : "none";
  if (tab === "sessions") loadSessions();
}

// ── Sessions ──────────────────────────────────────────────────────────────────
function saveSession(id) {
  sessionId = id;
  chrome.storage.local.set({ lastSessionId: id });
}

async function restoreSession() {
  const data = await chrome.storage.local.get("lastSessionId");
  if (!data.lastSessionId) return;
  sessionId = data.lastSessionId;
  try {
    const r = await fetch(`${BACKEND}/api/sessions/${sessionId}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return;
    const { messages } = await r.json();
    if (messages?.length) {
      messagesEl.innerHTML = "";
      messages.forEach(m => appendMsg(m.role, m.content));
    }
  } catch {}
}

async function startNewSession() {
  sessionId = null;
  chrome.storage.local.remove("lastSessionId");
  messagesEl.innerHTML = "";
  const welcome = document.createElement("div");
  welcome.className = "msg assistant";
  welcome.id = "welcome-msg";
  welcome.innerHTML = `<div class="bubble" id="welcome-text"></div>`;
  messagesEl.appendChild(welcome);
  setWelcome();
  switchTab("chat");
}

async function loadSessions() {
  try {
    const { sessions } = await fetch(`${BACKEND}/api/sessions`).then(r => r.json());
    sessionsPanel.innerHTML = "";
    if (!sessions.length) {
      sessionsPanel.innerHTML = `<div class="empty-state"><p>No sessions yet</p></div>`;
      return;
    }
    sessions.forEach(s => {
      const div = document.createElement("div");
      div.className = "session-item";
      div.innerHTML =
        `<div class="session-item-main">` +
          `<div class="session-id">Session ${s.id}</div>` +
          `<div class="session-url">${escHtml(s.last_url || "-")}</div>` +
          `<div class="session-time">${new Date(s.created_at).toLocaleDateString()}</div>` +
        `</div>` +
        `<button class="session-delete" title="Delete session">✕</button>`;
      div.querySelector(".session-item-main").addEventListener("click", () => loadSessionChat(s.id));
      div.querySelector(".session-delete").addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete session ${s.id}?`)) return;
        await fetch(`${BACKEND}/api/sessions/${s.id}`, { method: "DELETE" });
        if (sessionId === s.id) {
          sessionId = null;
          chrome.storage.local.remove("lastSessionId");
        }
        div.remove();
        if (!sessionsPanel.querySelector(".session-item")) {
          sessionsPanel.innerHTML = `<div class="empty-state"><p>No sessions yet</p></div>`;
        }
      });
      sessionsPanel.appendChild(div);
    });
  } catch {
    sessionsPanel.innerHTML = `<div class="empty-state"><p>Backend offline</p></div>`;
  }
}

async function loadSessionChat(id) {
  sessionId = id;
  saveSession(id);
  switchTab("chat");
  messagesEl.innerHTML = "";
  try {
    const { messages } = await fetch(`${BACKEND}/api/sessions/${id}`).then(r => r.json());
    messages.forEach(m => appendMsg(m.role, m.content));
  } catch {
    appendMsg("assistant", "Could not load history.");
  }
}

function bg(type, extra = {}) {
  return new Promise(resolve => chrome.runtime.sendMessage({ type, ...extra }, res => resolve(res || null)));
}

// ── FASTag Search Tab ──────────────────────────────────────────────────────────
const FASTAG_FIELD_GROUPS = [
  {
    label: "Customer Info",
    keys: ["Customer Name", "Name", "Full Name", "Mobile", "Mobile No", "Mobile Number", "Phone",
           "Customer ID", "Customer Id", "Cust ID", "Cust Id", "Cust No"],
  },
  {
    label: "Tag Details",
    keys: ["Tag ID", "Tag Id", "Tag Serial", "Tag Serial No", "Serial Number", "Serial No",
           "VRN", "Vehicle No", "Vehicle Number", "Vehicle Registration", "Registration No",
           "Status", "Tag Status", "FASTag Status"],
  },
  {
    label: "Financial",
    keys: ["Balance", "Wallet Balance", "Available Balance",
           "Bank", "Bank Name", "Issuer Bank", "Issuer"],
  },
  {
    label: "KYC & Vehicle",
    keys: ["KYC", "KYC Status", "Vehicle Class", "Class", "Class of Vehicle", "Tag Class"],
  },
  {
    label: "Dates",
    keys: ["Activation Date", "Activated On", "Issue Date", "Issued On", "Created", "Created At",
           "Last Transaction", "Last Txn", "Last Transaction Date", "Last Recharge"],
  },
];

async function handleFastagSearch() {
  const value = document.getElementById("ft-input").value.trim();
  if (!value || isLoading) return;

  if (ftSearchType === "mobile" && !/^[6-9]\d{9}$/.test(value)) {
    ftShowError("Enter a valid 10-digit Indian mobile number (starts with 6–9).");
    return;
  }
  if (ftSearchType === "customer_id" && !/^\d{4,12}$/.test(value)) {
    ftShowError("Enter a valid customer ID (4–12 digits).");
    return;
  }

  document.getElementById("ft-results").innerHTML = "";
  await runFastagSearch(ftSearchType, value);
}

async function runFastagSearch(searchType, value) {
  setLoading(true);

  const query = searchType === "mobile"
    ? `Search fastag report for mobile number ${value} and show customer details`
    : `Search fastag report for customer ID ${value} and show customer details`;

  const tab = await bg("GET_CURRENT_TAB");
  const tabId = tab?.tabId;
  const tabUrl = tab?.url || "";

  if (!tabUrl.includes("bluvo.in")) {
    ftShowError("Please open the Bluvo admin panel in your browser tab first.");
    setLoading(false);
    return;
  }

  try {
    // Step 1: Navigate to FASTag Reports if not already there
    if (!tabUrl.includes("/admin/fastag/reports")) {
      ftLog("Opening FASTag Reports…");
      const origin = new URL(tabUrl).origin;
      await bg("NAVIGATE", { url: `${origin}/admin/fastag/reports`, tabId });
      ftLog("Waiting for page to load…");
      await waitForStable(tabId, 9000);
    }

    // Step 2: Open the filter panel if a Filter button exists (reveals search inputs)
    ftLog("Opening filter panel…");
    const pa = await bg("GET_PAGE_ACTIONS", { tabId }) || {};
    const buttons = pa.buttons || [];
    const filterBtn = buttons.find(b => /^filter$/i.test(b.trim())) ||
                      buttons.find(b => /filter/i.test(b.trim()));
    if (filterBtn) {
      await bg("EXECUTE_ACTION", { tabId, action: { type: "click_text", text: filterBtn } });
      await sleep(700);
    }

    // Step 3: Type value — tries visible inputs, falls back to DOM scan
    ftLog(`Entering ${searchType === "mobile" ? "mobile number" : "customer ID"}…`);
    let typed = await bg("FIND_AND_TYPE", { tabId, value });

    // If still not found, wait another second for React to render and retry once
    if (!typed?.ok) {
      await sleep(1000);
      typed = await bg("FIND_AND_TYPE", { tabId, value });
    }

    if (!typed?.ok) {
      ftShowError("Could not find the search input. Please click the Filter button on the page manually and try again.");
      setLoading(false);
      return;
    }
    await sleep(400);

    // Step 4: Click the Search button
    ftLog("Clicking Search…");
    const pa2 = await bg("GET_PAGE_ACTIONS", { tabId }) || {};
    const btns2 = pa2.buttons || [];
    const searchBtnText =
      btns2.find(b => /^search$/i.test(b.trim())) ||
      btns2.find(b => /search/i.test(b.trim())) ||
      "Search";
    await bg("EXECUTE_ACTION", { tabId, action: { type: "click_text", text: searchBtnText } });

    // Step 5: Wait for results
    ftLog("Waiting for results…");
    await waitForResults(tabId);
    ftClearLogs();

    // Step 6: Extract and display
    const observations = [await bg("INJECT_EXTRACT", { tabId })];
    await ftShowResults(tabId, searchType, value, query, observations);

  } catch (e) {
    ftClearLogs();
    ftShowError("Error: " + e.message);
  }

  setLoading(false);
}

async function ftShowResults(tabId, searchType, value, query, observations) {
  // Give the table a final moment to settle after the agent loop ends
  await sleep(1200);
  const screenshot = await captureScreenshot(tabId);
  const ftData = await bg("GET_FASTAG_DATA", { tabId });
  if (ftData?.records?.length) {
    renderFastagCards(ftData.records, searchType, value);
  } else {
    await streamFastagAnswer(query, observations, screenshot);
  }
}

function renderFastagCards(records, searchType, value) {
  const ftResults = document.getElementById("ft-results");
  const allShownKeys = FASTAG_FIELD_GROUPS.flatMap(g => g.keys);

  const header = document.createElement("div");
  header.className = "ft-result-header";
  const label = searchType === "mobile" ? "mobile" : "customer ID";
  header.innerHTML = `Found <strong>${records.length}</strong> result(s) for ${label}: <strong>${escHtml(value)}</strong>`;
  ftResults.appendChild(header);

  records.forEach((record, idx) => {
    const card = document.createElement("div");
    card.className = "ft-result-card";

    let html = `<div class="ft-card-index">#${idx + 1}</div>`;

    for (const group of FASTAG_FIELD_GROUPS) {
      const matched = group.keys.filter(k => record[k] !== undefined && String(record[k]).trim() !== "");
      if (!matched.length) continue;

      html += `<div class="ft-field-group">`;
      html += `<div class="ft-field-group-label">${group.label}</div>`;
      for (const k of matched) {
        const val = String(record[k]).trim();
        const isStatus = /status/i.test(k);
        let valueHtml;
        if (isStatus) {
          const cls = /\bactive\b/i.test(val) ? "ft-badge-green"
            : /block|suspend|cancel/i.test(val) ? "ft-badge-red"
            : /pending|inactive|kyc/i.test(val) ? "ft-badge-yellow"
            : "ft-badge-gray";
          valueHtml = `<span class="ft-badge ${cls}">${escHtml(val)}</span>`;
        } else {
          valueHtml = `<span class="ft-field-value">${escHtml(val)}</span>`;
        }
        html += `<div class="ft-field"><span class="ft-field-label">${escHtml(k)}</span>${valueHtml}</div>`;
      }
      html += `</div>`;
    }

    // Any remaining columns not in the predefined groups
    const remaining = Object.entries(record).filter(
      ([k, v]) => !allShownKeys.includes(k) && String(v).trim() !== "" && k !== "S.No" && k !== "#"
    );
    if (remaining.length) {
      html += `<div class="ft-field-group"><div class="ft-field-group-label">Other</div>`;
      for (const [k, v] of remaining) {
        html += `<div class="ft-field"><span class="ft-field-label">${escHtml(k)}</span><span class="ft-field-value">${escHtml(String(v).trim())}</span></div>`;
      }
      html += `</div>`;
    }

    card.innerHTML = html;
    ftResults.appendChild(card);
  });
}

async function streamFastagAnswer(query, observations, screenshot = null) {
  const ftResults = document.getElementById("ft-results");
  const typingEl = document.createElement("div");
  typingEl.className = "msg assistant";
  typingEl.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;
  ftResults.appendChild(typingEl);

  try {
    const payload = observations.slice(-3).map(slimObservationForAnswer);
    const body = { message: query, page_data: payload };
    if (screenshot) body.screenshot = screenshot;
    const res = await fetchWithRetry(`${BACKEND}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`chat failed: ${await res.text()}`);

    typingEl.remove();
    const answerDiv = document.createElement("div");
    answerDiv.className = "ft-answer-text";
    ftResults.appendChild(answerDiv);
    let full = "";

    await readSSE(res, (ev, data) => {
      if (ev === "token") {
        full += JSON.parse(data);
        answerDiv.innerHTML = renderMarkdown(full);
        ftResults.scrollTop = ftResults.scrollHeight;
      }
    });
  } catch (e) {
    typingEl.remove();
    ftShowError("Could not retrieve answer: " + e.message);
  }
}

function ftLog(text) {
  const ftResults = document.getElementById("ft-results");
  const div = document.createElement("div");
  div.className = "ft-step-log";
  div.textContent = text;
  ftResults.appendChild(div);
  ftResults.scrollTop = ftResults.scrollHeight;
}

function ftClearLogs() {
  document.getElementById("ft-results").querySelectorAll(".ft-step-log").forEach(el => el.remove());
}

function ftShowError(msg) {
  const ftResults = document.getElementById("ft-results");
  ftClearLogs();
  const div = document.createElement("div");
  div.className = "ft-error";
  div.textContent = msg;
  ftResults.appendChild(div);
}

// Init chat tab layout
const chatTabEl = document.getElementById("chat-tab");
chatTabEl.style.display = "flex";
chatTabEl.style.flexDirection = "column";
chatTabEl.style.flex = "1";
chatTabEl.style.overflow = "hidden";
