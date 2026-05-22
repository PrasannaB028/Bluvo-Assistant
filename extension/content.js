if (!chrome.runtime.id) { /* context dead, skip */ }

// ── Action executor ───────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "PING") { sendResponse({ ok: true }); return; }
  if (msg.type === "EXECUTE_ACTION") {
    sendResponse({ ok: executeAction(msg.action) });
    return;
  }
});

function executeAction(action) {
  switch (action.action) {
    case "set_date":  return setDateRange(action.range);
    case "click":     return clickByText(action.text);
    case "next_page": return clickPage("next");
    case "prev_page": return clickPage("prev");
    default:          return false;
  }
}

function setDateRange(range) {
  const LABELS = {
    last_7_days:   ["past 7 days", "last 7 days", "7 days", "last 7", "last7"],
    last_30_days:  ["past 30 days", "last 30 days", "30 days", "last 30"],
    current_month: ["current month", "this month"],
    last_month:    ["last month", "previous month", "prev month"],
    today:         ["today"],
  };
  const targets = LABELS[range] || [range.replace(/_/g, " ")];
  for (const el of document.querySelectorAll(
    "button,.tab,[role='tab'],[class*='tab'],[class*='filter-btn'],[class*='period'],[class*='range-btn']"
  )) {
    if (targets.some((t) => (el.innerText || "").toLowerCase().trim().includes(t))) {
      el.click(); return true;
    }
  }
  for (const sel of document.querySelectorAll("select")) {
    for (const opt of sel.options) {
      if (targets.some((t) => opt.text.toLowerCase().includes(t))) {
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }
  }
  for (const a of document.querySelectorAll("a")) {
    if (targets.some((t) => (a.innerText || "").toLowerCase().trim().includes(t))) {
      a.click(); return true;
    }
  }
  return false;
}

function clickByText(text) {
  const lower = text.toLowerCase().trim();
  for (const el of document.querySelectorAll(
    "button,a,[role='button'],[class*='btn'],input[type='submit'],input[type='button']"
  )) {
    const t = (el.innerText || el.value || el.getAttribute("aria-label") || "").toLowerCase().trim();
    if (t === lower || t.includes(lower)) { el.click(); return true; }
  }
  return false;
}

function clickPage(direction) {
  const patterns = direction === "next"
    ? ["next", ">", "›", "→", "next page"]
    : ["prev", "previous", "<", "‹", "←", "previous page"];
  for (const el of document.querySelectorAll(
    "[class*='next'],[class*='prev'],[aria-label],button,a,[class*='pag']"
  )) {
    const text  = (el.innerText || "").toLowerCase().trim();
    const label = (el.getAttribute("aria-label") || "").toLowerCase();
    if (patterns.some((p) => text.includes(p) || label.includes(p))) {
      if (!el.disabled && !el.classList.contains("disabled")) { el.click(); return true; }
    }
  }
  return false;
}

// ── SPA navigation detection ──────────────────────────────
(function () {
  let lastPath = location.pathname + location.search;
  let timer    = null;
  let obs      = null;

  function isAlive() {
    try { return !!chrome.runtime.id; } catch { return false; }
  }
  function cleanup() {
    if (obs) { obs.disconnect(); obs = null; }
    clearTimeout(timer);
  }
  function notifyNav() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!isAlive()) { cleanup(); return; }
      const current = location.pathname + location.search;
      if (current !== lastPath) {
        lastPath = current;
        try {
          // Send immediately — sidepanel will start its 15s wait
          chrome.runtime.sendMessage({ type: "SPA_NAVIGATION", url: location.href });
        } catch { cleanup(); }
      }
    }, 400);
  }

  const _push    = history.pushState.bind(history);
  const _replace = history.replaceState.bind(history);
  history.pushState    = function (...args) { _push(...args);    notifyNav(); };
  history.replaceState = function (...args) { _replace(...args); notifyNav(); };
  window.addEventListener("popstate", notifyNav);

  let lastTitle = document.title;
  const headEl  = document.querySelector("head") || document.documentElement;
  obs = new MutationObserver(() => {
    if (!isAlive()) { cleanup(); return; }
    if (document.title !== lastTitle) { lastTitle = document.title; notifyNav(); }
  });
  obs.observe(headEl, { childList: true, subtree: true, characterData: true });
})();