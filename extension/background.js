chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ tabId: tab.id });
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!tab.url) return;
  const enabled = tab.url.startsWith("http://") || tab.url.startsWith("https://");
  await chrome.sidePanel.setOptions({ tabId, enabled, path: "sidepanel.html" });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case "GET_CURRENT_TAB":
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) =>
        sendResponse(tab ? { tabId: tab.id, url: tab.url, title: tab.title } : null));
      return true;

    case "INJECT_EXTRACT":
      injectAndExtract(msg.tabId).then(sendResponse);
      return true;

    case "EXTRACT_PAGE":
      chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) =>
        sendResponse(tab ? await injectAndExtract(tab.id) : null));
      return true;

    case "NAVIGATE":
      navigateAndExtract(msg.url, msg.tabId).then(sendResponse);
      return true;

    case "EXECUTE_ACTION":
      executeActionInTab(msg.action, msg.tabId).then(sendResponse);
      return true;

    case "GET_PAGE_ACTIONS":
      getPageActions(msg.tabId).then(sendResponse);
      return true;

    case "WAIT_AND_EXTRACT":
      new Promise(r => setTimeout(r, msg.ms || 2000))
        .then(() => injectAndExtract(msg.tabId))
        .then(sendResponse);
      return true;

    case "CAPTURE_PAGE":
      captureVisiblePage(msg.tabId).then(sendResponse);
      return true;

    case "CAPTURE_SCREENSHOT":
      captureScreenshot(msg.tabId, msg.quality || 55).then(sendResponse);
      return true;

    case "GET_FASTAG_DATA":
      getFastagData(msg.tabId).then(sendResponse);
      return true;

    case "FIND_SEARCH_INPUT":
      findSearchInput(msg.tabId).then(sendResponse);
      return true;

    case "FIND_AND_TYPE":
      findAndType(msg.tabId, msg.value).then(sendResponse);
      return true;

    case "SET_DATE_INPUTS":
      setDateInputs(msg.tabId, msg.startStr, msg.endStr).then(sendResponse);
      return true;
  }
});

// ── Execute action via content script ─────────────────────────────────────────
async function executeActionInTab(action, tabId) {
  if (!tabId) tabId = await getActiveTabId();
  if (!tabId) return { ok: false, error: "No active tab" };
  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: "EXECUTE_ACTION", action });
    if (result) return result;
  } catch {}
  return await directExecute(tabId, action);
}

async function directExecute(tabId, action) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: doAction,
      args: [action],
    });
    return result?.result || { ok: false, error: "No result" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Runs inside page — self-contained fallback executor
function doAction(action) {
  function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
  function vis(el) { return el && el.offsetParent !== null && el.offsetWidth > 0; }
  function txt(el) { return (el.innerText || el.textContent || "").trim().replace(/\s+/g, " "); }

  async function clickByText(text) {
    const lower = text.trim().toLowerCase();
    // Pass 1: exact match on real interactive elements (avoids clicking labels/spans)
    const interactive = [...document.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']")];
    let el = interactive.find(e => vis(e) && txt(e).toLowerCase() === lower);
    // Pass 2: exact match on all
    if (!el) {
      const all = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], .btn, li, span, div")];
      el = all.find(e => vis(e) && txt(e).toLowerCase() === lower);
    }
    // Pass 3: partial match on interactive
    if (!el) el = interactive.find(e => vis(e) && txt(e).toLowerCase().includes(lower));
    // Pass 4: partial match all
    if (!el) {
      const all = [...document.querySelectorAll("button, a, [role='button'], [role='tab'], .btn, li, span, div")];
      el = all.find(e => vis(e) && txt(e).toLowerCase().includes(lower));
    }
    if (!el) return { ok: false, error: `"${text}" not found` };
    el.scrollIntoView({ block: "center" });
    el.click();
    await wait(350);
    return { ok: true, clicked: txt(el).substring(0, 60) };
  }

  async function selectOption(selector, value) {
    const el = document.querySelector(selector);
    if (!el) return { ok: false, error: `Selector not found: ${selector}` };
    if (el.tagName === "SELECT") {
      const lower = value.toLowerCase();
      for (const opt of el.options) {
        if (opt.text.toLowerCase().includes(lower) || opt.value.toLowerCase().includes(lower)) {
          el.value = opt.value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
          await wait(500);
          return { ok: true, selected: opt.text };
        }
      }
    }
    return { ok: false, error: "Option not found" };
  }

  async function typeInto(selector, text) {
    const el = document.querySelector(selector);
    if (!el) return { ok: false, error: `Input not found: ${selector}` };
    el.focus();
    await wait(60);
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (nativeSetter) {
      nativeSetter.call(el, "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(50);
      nativeSetter.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      el.value = "";
      for (const ch of text) {
        el.value += ch;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        await wait(15);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" }));
    el.dispatchEvent(new KeyboardEvent("keyup",   { bubbles: true, key: "End" }));
    await wait(200);
    return { ok: true };
  }

  switch (action.type) {
    case "click_text":  return clickByText(action.text);
    case "click_row": {
      const idx = action.row_index || 0;
      const rows = [...document.querySelectorAll("table tbody tr, table tr")]
        .filter(r => r.offsetParent !== null && r.querySelectorAll("td").length > 0);
      const row = rows[idx];
      if (!row) return Promise.resolve({ ok: false, error: `Row ${idx} not found` });
      const link = row.querySelector("a[href], button");
      if (link) { link.click(); return wait(400).then(() => ({ ok: true, clicked: "link in row" })); }
      row.click();
      return wait(400).then(() => ({ ok: true, clicked: `row ${idx}` }));
    }
    case "select_opt":  return selectOption(action.selector, action.value);
    case "type_text":   return typeInto(action.selector, action.text);
    case "scroll_down": window.scrollBy(0, action.amount || 600); return Promise.resolve({ ok: true });
    case "wait":        return wait(action.ms || 1000).then(() => ({ ok: true }));
    default:            return Promise.resolve({ ok: false, error: "Unknown: " + action.type });
  }
}

// ── Get interactable elements on page ─────────────────────────────────────────
async function getPageActions(tabId) {
  if (!tabId) tabId = await getActiveTabId();
  if (!tabId) return null;
  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: "GET_PAGE_ACTIONS" });
    if (result) return result;
  } catch {}
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        function txt(el) { return (el.innerText || el.textContent || "").trim().replace(/\s+/g, " "); }
        function vis(el) { return el.offsetParent !== null && el.offsetWidth > 0; }
        const buttons = [];
        document.querySelectorAll("button,[role='button'],[role='tab'],.btn").forEach(el => {
          if (!vis(el)) return;
          const t = txt(el).substring(0, 80);
          if (t && !buttons.includes(t)) buttons.push(t);
        });
        const selects = [...document.querySelectorAll("select")].filter(vis).map(sel => ({
          id: sel.id, name: sel.name,
          options: [...sel.options].map(o => o.text),
        }));
        const inputs = [...document.querySelectorAll(
            "input[type='text'],input[type='search'],input[type='number'],input[type='tel'],input[placeholder]"
          )].filter(vis).map(i => {
            const selector = i.id ? `#${i.id}`
              : i.name ? `input[name="${i.name}"]`
              : i.placeholder ? `input[placeholder="${i.placeholder}"]`
              : null;
            return selector ? { placeholder: i.placeholder, id: i.id, name: i.name, type: i.type, selector } : null;
          }).filter(Boolean);
        const links = [...document.querySelectorAll("a")]
          .filter(vis)
          .map(a => ({ text: txt(a).substring(0, 80), href: a.href }))
          .filter(a => a.text || a.href)
          .slice(0, 80);
        const menuItems = [...document.querySelectorAll("nav a, aside a, [role='menu'] a, li a, .menu a")]
          .filter(vis)
          .map(a => ({ text: txt(a).substring(0, 80), href: a.href }))
          .filter(a => a.text || a.href)
          .slice(0, 40);
        const nextBtn = [...document.querySelectorAll("button,a")]
          .find(e => vis(e) && /next/i.test(txt(e)));
        return {
          url: window.location.href,
          buttons,
          dateFilters: buttons.filter(b => /7 day|week|month|year|today|range|custom|past|current/i.test(b)),
          selects, inputs, links, menuItems,
          hasNextPage: !!nextBtn,
        };
      },
    });
    return result?.result || null;
  } catch (e) {
    return { error: e.message };
  }
}

// ── Navigate + smart wait + extract ───────────────────────────────────────────
async function navigateAndExtract(url, tabId) {
  if (!tabId) tabId = await getActiveTabId();
  if (!tabId) return { error: "No active tab" };
  await chrome.tabs.update(tabId, { url });
  await waitForLoad(tabId, 12000);
  await waitForPageStable(tabId, 6000);
  return await injectAndExtract(tabId);
}

async function injectAndExtract(tabId) {
  if (!tabId) tabId = await getActiveTabId();
  if (!tabId) return { error: "No tab" };
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractPageData,
    });
    return result?.result || { error: "No result" };
  } catch (e) {
    return { error: e.message };
  }
}

async function waitForLoad(tabId, timeout = 10000) {
  return new Promise(resolve => {
    const handler = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(handler);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(handler);
    setTimeout(resolve, timeout);
  });
}

// Poll until page DOM is stable: no spinners, body text length unchanged, readyState complete
async function waitForPageStable(tabId, timeout = 6000) {
  const start = Date.now();
  let prevBodyLen = 0;
  let stableCount = 0;

  while (Date.now() - start < timeout) {
    await new Promise(r => setTimeout(r, 400));
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => ({
          ready:      document.readyState === "complete",
          bodyLen:    (document.body?.innerText || "").length,
          hasSpinner: !!document.querySelector(
            '[class*="spinner"],[class*="loading"],[class*="skeleton"],[class*="loader"]'
          ),
          tableRows:  document.querySelectorAll("table tbody tr").length,
        }),
      });
      const s = res?.result;
      if (!s) break;

      const bodyStable = Math.abs(s.bodyLen - prevBodyLen) < 50;
      prevBodyLen = s.bodyLen;

      if (s.ready && !s.hasSpinner && bodyStable && s.bodyLen > 80) {
        stableCount++;
        if (stableCount >= 2) break; // stable for ~800 ms — good enough
      } else {
        stableCount = 0;
      }
    } catch {
      break;
    }
  }
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id || null;
}

async function captureVisiblePage(tabId) {
  try {
    let windowId;
    if (tabId) {
      const tab = await chrome.tabs.get(tabId);
      windowId = tab.windowId;
    }
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    return { ok: true, dataUrl };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Capture compressed JPEG screenshot — much smaller than PNG, good for LLM vision
async function captureScreenshot(tabId, quality = 55) {
  try {
    let windowId;
    if (tabId) {
      const tab = await chrome.tabs.get(tabId);
      windowId = tab.windowId;
    }
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality });
    // Return just the base64 part (strip the data:image/jpeg;base64, prefix)
    const b64 = dataUrl.split(",")[1] || "";
    return { ok: true, b64, dataUrl };
  } catch (e) {
    return { ok: false, error: e.message, b64: "" };
  }
}

// ── Fill date range inputs by position (first=start, second=end) ─────────────
async function setDateInputs(tabId, startStr, endStr) {
  if (!tabId) tabId = await getActiveTabId();
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (s, e) => {
        function vis(el) { return el && el.offsetParent !== null && el.offsetWidth > 0; }
        function fill(el, val) {
          el.focus();
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (setter) {
            setter.call(el, val);
          } else {
            el.value = val;
          }
          el.dispatchEvent(new Event("input",  { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
        }
        const dateInputs = [...document.querySelectorAll(
          "input[type='date'], input[type='text'][placeholder*='date'], input[type='text'][placeholder*='Date'], " +
          "input[placeholder*='from'], input[placeholder*='From'], input[placeholder*='start'], input[placeholder*='Start'], " +
          "input[placeholder*='to'], input[placeholder*='To'], input[placeholder*='end'], input[placeholder*='End'], " +
          "input[name*='start'], input[name*='end'], input[name*='from'], input[name*='to'], " +
          "input[id*='start'], input[id*='end'], input[id*='from'], input[id*='to']"
        )].filter(vis);
        // Fallback: any two visible text inputs if no date-specific ones found
        const targets = dateInputs.length >= 2 ? dateInputs
          : [...document.querySelectorAll("input[type='text'], input:not([type])")].filter(vis);
        if (targets[0]) fill(targets[0], s);
        if (targets[1]) fill(targets[1], e);
        return { ok: true, found: targets.length };
      },
      args: [startStr, endStr],
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ── Find any visible input and type into it (React-compatible, no selector needed) ──
async function findAndType(tabId, value) {
  if (!tabId) tabId = await getActiveTabId();
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (val) => {
        function vis(el) { return el && el.offsetParent !== null && el.offsetWidth > 0 && el.offsetHeight > 0; }

        const allInputs = [...document.querySelectorAll("input")].filter(vis);
        const input =
          allInputs.find(i => /mobile|phone/i.test(i.placeholder + " " + i.name + " " + i.id)) ||
          allInputs.find(i => /search|customer|number|find/i.test(i.placeholder + " " + i.name + " " + i.id)) ||
          allInputs.find(i => i.type === "text" || i.type === "search" || i.type === "tel" || i.type === "number" || !i.type) ||
          allInputs[0];

        if (!input) return { ok: false, error: "No visible input found on page" };

        input.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (nativeSetter) {
          nativeSetter.call(input, "");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          nativeSetter.call(input, val);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          input.value = val;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" }));
        input.dispatchEvent(new KeyboardEvent("keyup",   { bubbles: true, key: "End" }));
        return { ok: true, placeholder: input.placeholder, id: input.id, name: input.name };
      },
      args: [value],
    });
    return res?.result || { ok: false, error: "Script returned nothing" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ── Find best visible search input on the page ────────────────────────────────
async function findSearchInput(tabId) {
  if (!tabId) tabId = await getActiveTabId();
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        function vis(el) { return el && el.offsetParent !== null && el.offsetWidth > 0; }
        function sel(el) {
          if (el.id) return `#${el.id}`;
          if (el.name) return `input[name="${el.name}"]`;
          if (el.placeholder) return `input[placeholder="${el.placeholder}"]`;
          // class-based
          const cls = [...el.classList].filter(c => c.length > 2 && !/\d{3,}/.test(c)).slice(0, 2).join(".");
          if (cls) return `input.${cls}`;
          // nth-child positional fallback
          const par = el.parentElement;
          if (par) {
            const idx = [...par.querySelectorAll("input")].indexOf(el);
            if (idx >= 0) return `${par.tagName.toLowerCase()} input:nth-of-type(${idx + 1})`;
          }
          return null;
        }
        const all = [...document.querySelectorAll(
          "input[type='text'], input[type='search'], input[type='tel'], input[type='number'], input:not([type])"
        )].filter(vis);
        // Prefer inputs whose placeholder/name/id suggests mobile/search
        const best =
          all.find(i => /mobile|phone/i.test(i.placeholder + " " + i.name + " " + i.id)) ||
          all.find(i => /search|customer|number|find/i.test(i.placeholder + " " + i.name + " " + i.id)) ||
          all[0];
        if (!best) return null;
        return { selector: sel(best), placeholder: best.placeholder, id: best.id, name: best.name };
      },
    });
    return res?.result || null;
  } catch (e) {
    return null;
  }
}

// ── Extract FASTag report table data from page ────────────────────────────────
async function getFastagData(tabId) {
  if (!tabId) tabId = await getActiveTabId();
  if (!tabId) return { records: [], count: 0 };
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractFastagTableData,
    });
    return result?.result || { records: [], count: 0 };
  } catch (e) {
    return { records: [], count: 0, error: e.message };
  }
}

function extractFastagTableData() {
  const FASTAG_RE = /mobile|phone|vrn|vehicle|tag|customer|status|balance|kyc|bank|activation|serial|wallet|class/i;

  function cellText(el) {
    return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  const records = [];

  document.querySelectorAll("table").forEach(table => {
    const allRows = [...table.querySelectorAll("tr")];
    if (allRows.length < 2) return;

    const headRow = table.querySelector("thead tr") || allRows[0];
    const headers = [...headRow.querySelectorAll("th, td")].map(cellText);
    if (!headers.length || !headers.some(h => FASTAG_RE.test(h))) return;

    const bodyRows = table.querySelector("tbody")
      ? [...table.querySelectorAll("tbody tr")]
      : allRows.slice(1);

    bodyRows.forEach(row => {
      const cells = [...row.querySelectorAll("td")];
      if (!cells.length) return;
      const rec = {};
      cells.forEach((cell, i) => {
        const key = headers[i];
        if (key) rec[key] = cellText(cell);
      });
      if (Object.values(rec).some(v => v.length > 0)) records.push(rec);
    });
  });

  return { records, count: records.length };
}

// ── Full page data extractor (injected into page) ─────────────────────────────
function extractPageData() {
  function cellText(el) {
    return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  function extractTables() {
    return [...document.querySelectorAll("table")].map(table => {
      const allRows = [...table.querySelectorAll("tr")];
      if (!allRows.length) return null;
      let headers = [...table.querySelectorAll("thead th, thead td")].map(cellText);
      let dataRows;
      if (headers.length === 0) {
        headers = [...allRows[0].querySelectorAll("th, td")].map(cellText);
        dataRows = allRows.slice(1);
      } else {
        dataRows = [...table.querySelectorAll("tbody tr")];
      }
      const rows = dataRows.map(tr => {
        const obj = {};
        [...tr.querySelectorAll("td, th")].forEach((td, i) => {
          obj[headers[i] || `col${i}`] = cellText(td);
        });
        return obj;
      }).filter(r => Object.values(r).some(v => v.length > 0));
      return rows.length ? { headers, rows: rows.slice(0, 100) } : null;
    }).filter(Boolean);
  }

  function extractMetrics() {
    const metrics = {};
    const seen = new Set();
    document.querySelectorAll(
      "[class*='card'],[class*='stat'],[class*='metric'],[class*='tile'],[class*='widget'],[class*='summary']"
    ).forEach(card => {
      const t = cellText(card);
      if (!t || t.length > 300 || seen.has(t)) return;
      seen.add(t);
      const lines = t.split(/\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length < 2) return;
      const val = lines.find(l => /[\d,₹%\/]/.test(l) && l.length < 40);
      const label = lines.find(l => l !== val && l.length < 80 && !/^\d/.test(l));
      if (val && label) metrics[label] = val;
    });
    return metrics;
  }

  function extractErrors() {
    const found = new Set();
    document.querySelectorAll("[class*='error'],[class*='alert'],[class*='warning'],[role='alert']")
      .forEach(el => {
        const t = cellText(el);
        if (t && t.length > 4 && t.length < 300) found.add(t);
      });
    return [...found].slice(0, 10);
  }

  function extractLinks() {
    const seen = new Set();
    return [...document.querySelectorAll("a")].map(a => {
      const text = cellText(a);
      const href = a.href || "";
      const key = `${text}|${href}`;
      if (!href || seen.has(key)) return null;
      seen.add(key);
      return { text: text.substring(0, 120), href };
    }).filter(Boolean).slice(0, 120);
  }

  function extractSiteDateTime() {
    const result = { site_date: null, site_time: null };
    const datePattern = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*[,.]?\s*\d{1,2}\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(\s+\d{4})?/i;
    const timePattern = /\b\d{1,2}:\d{2}\s*(am|pm)?\b/i;
    const fullDatePattern = /\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/;
    for (const el of document.querySelectorAll("*")) {
      if (el.children.length > 3) continue;
      const t = (el.innerText || el.textContent || "").trim();
      if (!t || t.length > 60) continue;
      if (!result.site_date && (t.match(datePattern) || t.match(fullDatePattern))) result.site_date = t;
      if (!result.site_time && t.match(timePattern)) result.site_time = t;
      if (result.site_date && result.site_time) break;
    }
    return result;
  }

  function dedupText(raw) {
    const blocks = raw.split(/\n{2,}/);
    const seen = new Set();
    const out = [];
    for (const block of blocks) {
      const key = block.replace(/\s+/g, " ").trim().toLowerCase();
      if (key.length > 3 && !seen.has(key)) { seen.add(key); out.push(block.trim()); }
    }
    const joined = out.join("\n\n").split("\n");
    const deduped = [];
    let prev = "";
    for (const line of joined) {
      const k = line.trim().toLowerCase();
      if (k !== prev) { deduped.push(line); prev = k; }
    }
    return deduped.join("\n");
  }

  function extractKeyValues() {
    const pairs = {};
    // 2-column tables (label | value) — common in detail/record pages
    document.querySelectorAll("table tr").forEach(row => {
      const cells = row.querySelectorAll("td, th");
      if (cells.length === 2) {
        const k = cellText(cells[0]);
        const v = cellText(cells[1]);
        if (k && v && k.length < 80 && v.length < 300 && !/^\d+$/.test(k)) {
          pairs[k] = v;
        }
      }
    });
    // Definition lists
    document.querySelectorAll("dl").forEach(dl => {
      const terms = [...dl.querySelectorAll("dt")];
      const defs  = [...dl.querySelectorAll("dd")];
      terms.forEach((term, i) => {
        if (defs[i]) pairs[cellText(term)] = cellText(defs[i]);
      });
    });
    // label + sibling/child value patterns
    document.querySelectorAll("[class*='label'],[class*='key'],[class*='field']").forEach(el => {
      const k = cellText(el);
      const v = cellText(el.nextElementSibling || el.parentElement?.querySelector("[class*='value']") || el);
      if (k && v && k !== v && k.length < 80 && v.length < 300) {
        pairs[k] = v;
      }
    });
    return pairs;
  }

  const rawBody = (document.body.innerText || "")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const { site_date, site_time } = extractSiteDateTime();

  return {
    url:       window.location.href,
    title:     document.title,
    site_date,
    site_time,
    text:      dedupText(rawBody).substring(0, 10000),
    tables:    extractTables(),
    keyValues: extractKeyValues(),
    metrics:   extractMetrics(),
    links:     extractLinks(),
    errors:    extractErrors(),
  };
}
