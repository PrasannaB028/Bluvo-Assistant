// Content script — action executor running inside bluvo.in pages

let _consoleErrors = [];
window.addEventListener("error", e => {
  _consoleErrors.push({ type: "error", message: e.message, line: e.lineno });
});
window.addEventListener("unhandledrejection", e => {
  _consoleErrors.push({ type: "rejection", message: String(e.reason) });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "EXECUTE_ACTION") {
    executeAction(msg.action).then(sendResponse);
    return true;
  }
  if (msg.type === "GET_PAGE_ACTIONS") {
    sendResponse(getPageActions());
    return true;
  }
  if (msg.type === "GET_ERRORS") {
    sendResponse({ errors: _consoleErrors });
    return true;
  }
  if (msg.type === "PING") {
    sendResponse({ alive: true, url: window.location.href });
    return true;
  }
});

// ── Execute a single action ───────────────────────────────────────────────────
async function executeAction(action) {
  try {
    switch (action.type) {
      case "click_text":   return await clickByText(action.text);
      case "click_sel":    return await clickBySelector(action.selector);
      case "click_row":    return await clickTableRow(action.row_index || 0);
      case "select_opt":   return await selectOption(action.selector, action.value);
      case "type_text":    return await typeInto(action.selector, action.text);
      case "scroll_down":  return scrollDown(action.amount || 600);
      case "wait":         return await wait(action.ms || 1000);
      default:             return { ok: false, error: "Unknown action: " + action.type };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ── Click by visible text (buttons, tabs, links) ──────────────────────────────
async function clickByText(text) {
  const lower = text.trim().toLowerCase();
  function vis(e) { return e.offsetParent !== null && e.offsetWidth > 0; }
  function txt(e) { return (e.innerText || e.textContent || "").trim().toLowerCase(); }

  // PASS 1 — exact match on real interactive elements (button, a, role=button)
  // This ensures we click the actual <button> and not a <span>/<div> label with the same text
  const interactive = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], input[type='button'], input[type='submit']")];
  let el = interactive.find(e => vis(e) && txt(e) === lower);

  // PASS 2 — exact match on broader set
  if (!el) {
    const all = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], .btn, li, span, div")];
    el = all.find(e => vis(e) && txt(e) === lower);
  }

  // PASS 3 — partial match on interactive elements only
  if (!el) {
    el = interactive.find(e => vis(e) && txt(e).includes(lower));
  }

  // PASS 4 — partial match on all
  if (!el) {
    const all = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], .btn, li, span, div")];
    el = all.find(e => vis(e) && txt(e).includes(lower));
  }

  if (!el) return { ok: false, error: `Element with text "${text}" not found` };

  el.scrollIntoView({ block: "center" });
  el.click();
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  await wait(350);
  return { ok: true, clicked: (el.innerText || "").trim().substring(0, 60) };
}

// ── Click by CSS selector ─────────────────────────────────────────────────────
async function clickBySelector(selector) {
  const el = document.querySelector(selector);
  if (!el) return { ok: false, error: `Selector "${selector}" not found` };
  el.click();
  await wait(300);
  return { ok: true };
}

// ── Select dropdown option ────────────────────────────────────────────────────
async function selectOption(selector, value) {
  const el = document.querySelector(selector);
  if (!el) return { ok: false, error: `Select "${selector}" not found` };
  const lower = value.toLowerCase();

  // Native <select>
  if (el.tagName === "SELECT") {
    for (const opt of el.options) {
      if (opt.text.toLowerCase().includes(lower) || opt.value.toLowerCase().includes(lower)) {
        el.value = opt.value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(500);
        return { ok: true, selected: opt.text };
      }
    }
    return { ok: false, error: `Option "${value}" not found in select` };
  }

  // Custom dropdown: click the trigger, then click the option
  el.click();
  await wait(400);
  const option = [...document.querySelectorAll("[role='option'], li, .option, .dropdown-item")]
    .find(o => (o.innerText || "").toLowerCase().includes(lower));
  if (option) {
    option.click();
    await wait(400);
    return { ok: true, selected: option.innerText.trim() };
  }
  return { ok: false, error: `Custom option "${value}" not found after opening dropdown` };
}

// ── Type into an input ────────────────────────────────────────────────────────
async function typeInto(selector, text) {
  const el = document.querySelector(selector);
  if (!el) return { ok: false, error: `Input "${selector}" not found` };
  el.focus();
  await wait(80);

  // Use native setter to bypass React's synthetic event system
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(60);
    nativeSetter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    // Fallback: character-by-character
    el.value = "";
    for (const char of text) {
      el.value += char;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(18);
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Also trigger keyboard events so React hooks pick it up
  el.dispatchEvent(new KeyboardEvent("keydown",  { bubbles: true, key: "End" }));
  el.dispatchEvent(new KeyboardEvent("keyup",    { bubbles: true, key: "End" }));
  await wait(250);
  return { ok: true };
}

// ── Click a table row by index ────────────────────────────────────────────────
async function clickTableRow(index) {
  const rows = [...document.querySelectorAll("table tbody tr, table tr")]
    .filter(r => r.offsetParent !== null && r.querySelectorAll("td").length > 0);
  const row = rows[index];
  if (!row) return { ok: false, error: `Table row ${index} not found (${rows.length} visible rows)` };

  // Try clicking a link or button inside the row first
  const link = row.querySelector("a[href], button");
  if (link) {
    link.click();
    await wait(400);
    return { ok: true, clicked: "link in row" };
  }

  // Click the row itself
  row.click();
  row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  row.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  await wait(400);
  return { ok: true, clicked: `row ${index}` };
}

// ── Scroll ────────────────────────────────────────────────────────────────────
function scrollDown(amount) {
  window.scrollBy({ top: amount, behavior: "smooth" });
  return { ok: true };
}

function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ── Discover what's interactable on this page ─────────────────────────────────
function getPageActions() {
  function txt(el) { return (el.innerText || el.textContent || "").trim().replace(/\s+/g, " "); }
  function vis(el) { return el.offsetParent !== null && el.offsetWidth > 0; }

  // Buttons and clickable tabs
  const buttons = [];
  document.querySelectorAll("button, [role='button'], [role='tab'], .btn").forEach(el => {
    if (!vis(el)) return;
    const t = txt(el).substring(0, 80);
    if (t && !buttons.includes(t)) buttons.push(t);
  });

  // Date filter / quick range buttons (common pattern)
  const dateFilters = buttons.filter(b =>
    /7 day|week|month|year|today|yesterday|range|custom|past|current/i.test(b)
  );

  // Select dropdowns
  const selects = [];
  document.querySelectorAll("select").forEach(sel => {
    if (!vis(sel)) return;
    selects.push({
      selector: sel.name || sel.id || sel.className.split(" ")[0],
      label: txt(sel.labels?.[0] || sel.closest("label") || sel.previousElementSibling || sel) || sel.name,
      options: [...sel.options].map(o => o.text),
    });
  });

  // Text inputs / search boxes — include a usable CSS selector for each
  const inputs = [];
  document.querySelectorAll(
    "input[type='text'], input[type='search'], input[type='number'], input[type='tel'], input[placeholder]"
  ).forEach(inp => {
    if (!vis(inp)) return;
    const selector = inp.id ? `#${inp.id}`
      : inp.name ? `input[name="${inp.name}"]`
      : inp.placeholder ? `input[placeholder="${inp.placeholder}"]`
      : null;
    if (selector) inputs.push({ placeholder: inp.placeholder, id: inp.id, name: inp.name, type: inp.type, selector });
  });

  // Pagination
  const pagination = {};
  const nextBtn = [...document.querySelectorAll("button, a")].find(e => vis(e) && /next/i.test(txt(e)));
  const prevBtn = [...document.querySelectorAll("button, a")].find(e => vis(e) && /prev/i.test(txt(e)));
  const pageInfo = [...document.querySelectorAll("*")].find(e => /page \d+ of \d+/i.test(txt(e)));
  if (nextBtn) pagination.hasNext = true;
  if (prevBtn) pagination.hasPrev = true;
  if (pageInfo) pagination.info = txt(pageInfo).match(/page.*?of.*?\d+/i)?.[0];

  return { buttons, dateFilters, selects, inputs, pagination, url: window.location.href };
}

