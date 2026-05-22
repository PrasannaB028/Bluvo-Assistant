// ── Run on every service-worker startup (SW can be killed & restarted) ──
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ── Enable side panel for all existing HTTP tabs ──────────
function enableForAllTabs() {
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) {
      if (tab.id && tab.url?.startsWith("http")) {
        chrome.sidePanel
          .setOptions({ tabId: tab.id, enabled: true, path: "sidepanel.html" })
          .catch(() => {});
      }
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  enableForAllTabs();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  enableForAllTabs();
});

// ── Fallback: open panel explicitly on icon click ─────────
chrome.action.onClicked.addListener(async (tab) => {
  if (tab.url?.startsWith("http")) {
    await chrome.sidePanel
      .setOptions({ tabId: tab.id, enabled: true, path: "sidepanel.html" })
      .catch(() => {});
  }
  await chrome.sidePanel.open({ tabId: tab.id }).catch(async () => {
    await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  });
});

// ── Enable/disable panel as tabs navigate ─────────────────
const _lastUrls = new Map();

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!tab.url) return;
  const allowed = tab.url.startsWith("http");

  chrome.sidePanel
    .setOptions({ tabId, enabled: allowed, path: allowed ? "sidepanel.html" : undefined })
    .catch(() => {});

  if (info.status === "complete" && tab.active && allowed) {
    const prev = _lastUrls.get(tabId);
    if (prev !== tab.url) {
      _lastUrls.set(tabId, tab.url);
      chrome.runtime.sendMessage({
        type: "PAGE_CHANGED",
        url: tab.url,
        data: { page_title: tab.title || "", url: tab.url },
      }).catch(() => {});
    }
  }
});

// ── Tab switch: notify sidepanel ──────────────────────────
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (!tab?.url?.startsWith("http")) return;
    chrome.runtime.sendMessage({
      type: "TAB_CHANGED",
      url: tab.url,
      data: { page_title: tab.title || "", url: tab.url },
    }).catch(() => {});
  });
});

// ── Message router ────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === "GET_PAGE_DATA") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.id) return sendResponse({ error: "No active tab" });

      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, func: extractDashboard, world: "MAIN" },
        (results) => {
          if (chrome.runtime.lastError) {
            sendResponse({ error: chrome.runtime.lastError.message });
          } else {
            sendResponse({ data: results?.[0]?.result || {} });
          }
        }
      );
    });
    return true;
  }

  if (msg.type === "EXECUTE_ACTION") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.id) return sendResponse({ ok: false, error: "No active tab" });
      chrome.tabs.sendMessage(
        tab.id,
        { type: "EXECUTE_ACTION", action: msg.action },
        (result) => {
          if (chrome.runtime.lastError) {
            sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            sendResponse(result || { ok: false });
          }
        }
      );
    });
    return true;
  }

  if (msg.type === "SPA_NAVIGATION") {
    const tabId = sender.tab?.id;
    if (tabId && msg.url) {
      chrome.runtime.sendMessage({
        type: "PAGE_CHANGED",
        url: msg.url,
        data: { page_title: "", url: msg.url },
      }).catch(() => {});
    }
    sendResponse({ ok: true });
  }
});

// ── Dashboard extraction (injected into page context) ─────
async function extractDashboard() {

  // ── Wait for page to stabilise ──────────────────────────
  async function waitForStable(maxMs) {
    maxMs = maxMs || 3000;
    return new Promise(function (resolve) {
      var SPINNERS = [
        ".spinner", ".loading", ".skeleton", ".loader",
        '[class*="spinner"]', '[class*="loading"]', '[class*="loader"]',
        '[class*="skeleton"]', ".overlay", '[class*="overlay"]',
      ];
      var lastH = 0, stableCount = 0, start = Date.now();
      function tick() {
        var busy = SPINNERS.some(function (sel) {
          return Array.from(document.querySelectorAll(sel)).some(function (el) {
            var s = window.getComputedStyle(el);
            return s.display !== "none" && s.visibility !== "hidden" && parseFloat(s.opacity) > 0.1;
          });
        });
        var h = document.body ? document.body.scrollHeight : 0;
        if (!busy && h === lastH && document.readyState === "complete") {
          stableCount++;
          if (stableCount >= 2) { resolve(); return; }
        } else { stableCount = 0; }
        lastH = h;
        if (Date.now() - start < maxMs) setTimeout(tick, 400); else resolve();
      }
      setTimeout(tick, 300);
    });
  }

  await waitForStable();

  // ── Basic page info ─────────────────────────────────────
  var pageTitle =
    (document.querySelector("h1,.page-title,.dashboard-title,.page-header h1,.card-title") || {}).innerText ||
    document.title || "";
  pageTitle = pageTitle.trim();

  var url = location.href;

  // ── User name ───────────────────────────────────────────
  var userName = "";
  document.querySelectorAll(
    '[class*="welcome"],[class*="greeting"],[class*="user-name"],[class*="username"],[class*="profile-name"],[class*="avatar-name"]'
  ).forEach(function (el) {
    var t = el.innerText?.trim() || "";
    var m = t.match(/(?:welcome|hello|hi)[,!\s]+([A-Za-z]+)/i);
    if (m && m[1] && !userName) userName = m[1];
  });

  // ── Meta tags ────────────────────────────────────────────
  var meta = {};
  document.querySelectorAll("meta[name],meta[property]").forEach(function (m) {
    var key = m.getAttribute("name") || m.getAttribute("property") || "";
    var val = m.getAttribute("content") || "";
    if (key && val && key.length < 60) meta[key] = val;
  });

  // ════════════════════════════════════════════════════════
  // METRICS — 6 complementary strategies
  // Every strategy calls addMetric() which deduplicates via seen set.
  // This ensures we capture KPIs from cards, tables, legends, inline
  // text, definition lists, and standalone numbers on ANY page layout.
  // ════════════════════════════════════════════════════════
  var metrics = [];
  var seen    = new Set();

  function addMetric(label, value) {
    if (!label || !value) return;
    label = String(label).replace(/\s+/g, " ").trim();
    value = String(value).replace(/\s+/g, " ").trim();
    if (label.length < 2 || label.length > 100) return;
    if (value.length < 1 || value.length > 80)  return;
    if (!/\d/.test(value)) return;          // value must contain at least one digit
    if (/^\d/.test(label))  return;         // label must not start with a digit
    var key = label.toLowerCase().substring(0, 40) + "::" + value.substring(0, 20);
    if (!seen.has(key)) { seen.add(key); metrics.push({ label: label, value: value }); }
  }

  // ── Strategy 1: Card / tile / KPI box extraction ─────────────
  var CARD_SEL = [
    ".card", ".stat-card", ".metric-card", ".kpi-card", ".summary-card",
    ".info-card", ".count-card", ".stats-card", ".dashboard-card",
    '[class*="card"]', '[class*="stat"]', '[class*="metric"]',
    '[class*="kpi"]', '[class*="count"]', '[class*="tile"]',
  ].join(",");

  // For container detection: explicit named classes only (no wildcards).
  // Wildcards like [class*="stat"] match internal sub-elements (stat-label,
  // stat-count) and cause valid metric cards to be falsely skipped.
  var CONTAINER_SKIP_SEL = [
    ".card", ".stat-card", ".metric-card", ".kpi-card", ".summary-card",
    ".info-card", ".count-card", ".stats-card", ".dashboard-card",
  ].join(",");

  document.querySelectorAll(CARD_SEL).forEach(function (el) {
    if (el.offsetWidth < 60 || el.offsetHeight < 40) return;
    var visibleChildCards = Array.from(el.querySelectorAll(CONTAINER_SKIP_SEL)).filter(function (c) {
      return c !== el && c.offsetWidth > 50 && c.offsetHeight > 30;
    });
    if (visibleChildCards.length >= 2) return;
    var text = el.innerText?.trim();
    if (!text || text.length > 500) return;
    text = text
      .replace(/view details?/gi, "")
      .replace(/learn more/gi, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    var lines = text.split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (lines.length < 2) return;
    var value = "", label = "";
    // Prefer semantic heading for label (avoids badge/description text)
    var titleEl = el.querySelector(
      "h1,h2,h3,h4,h5,h6,.card-title,.metric-title,.metric-label,.stat-label," +
      "[class*='title'],[class*='heading']"
    );
    if (titleEl) {
      var tText = titleEl.innerText?.trim() || "";
      if (tText && tText.length > 2 && tText.length < 80 && !/^\d/.test(tText)) label = tText;
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.length > 100) continue;
      if (!value && /\d/.test(line)) {
        var vm = line.match(/^[^\d]*[\d,]+(?:\.[\d,]+)*(?:\/\s*[\d,]+)*(?:\s*\([\d.]+%\))?/);
        if (vm && /\d/.test(vm[0])) value = line.trim();
      }
      if (!label && line.length > 2 && line.length < 80 &&
          !/^[\d(]/.test(line)) {
        label = line.trim();
      }
    }
    addMetric(label, value);
  });

  // ── Strategy 2: Definition lists <dl><dt><dd> ────────────────
  document.querySelectorAll("dl").forEach(function (dl) {
    if (dl.offsetParent === null) return;
    var dts = dl.querySelectorAll("dt");
    var dds = dl.querySelectorAll("dd");
    for (var i = 0; i < Math.min(dts.length, dds.length); i++) {
      var lbl2 = dts[i].innerText?.trim() || "";
      var val2 = (dds[i].innerText?.trim() || "").substring(0, 60);
      addMetric(lbl2, val2);
    }
  });

  // ── Strategy 3: 2-column key-value tables ────────────────────
  document.querySelectorAll("table").forEach(function (tbl) {
    if (tbl.offsetParent === null) return;
    tbl.querySelectorAll("tbody tr,tr").forEach(function (row) {
      var cells = row.querySelectorAll("td,th");
      if (cells.length !== 2) return;
      var lbl3 = cells[0].innerText?.trim() || "";
      var val3 = cells[1].innerText?.trim() || "";
      if (val3.length > 60) return;
      addMetric(lbl3, val3);
    });
  });

  // ── Strategy 4: Inline "Label: Value" anywhere on page ───────
  // Catches "RC Approved: 915", "Balance: 50,000", "FASTag Issued: 208/209"
  // in ANY element - pie legends, info panels, inline stats, etc.
  document.querySelectorAll(
    "p,li,span,div,td,th,label,small,b,strong,h1,h2,h3,h4,h5,h6"
  ).forEach(function (el) {
    if (el.offsetParent === null) return;
    if (el.children.length > 4) return;         // skip complex containers
    var t = el.innerText?.trim();
    if (!t || t.length > 120 || t.length < 4) return;
    // Match "Label: value" or "Label - value" or "Label -- value"
    var m4 = t.match(/^(.{2,65}?)\s*[:]\s*(.{1,50})$/);
    if (!m4) m4 = t.match(/^(.{2,65}?)\s+[-]{1,2}\s+(.{1,50})$/);
    if (!m4) return;
    var lbl4 = m4[1].trim();
    var val4 = m4[2].trim();
    if (!/\d/.test(val4)) return;               // value must contain a digit
    if (/^\d/.test(lbl4)) return;               // label must not start with digit
    if (lbl4.length < 2 || lbl4.length > 70) return;
    addMetric(lbl4, val4);
  });

  // ── Strategy 5: Chart / pie / donut legend items ─────────────
  document.querySelectorAll(
    "[class*='legend'] li,[class*='legend-item'],[class*='legend-series']," +
    ".apexcharts-legend-series,[class*='recharts-legend-item']"
  ).forEach(function (li) {
    if (li.offsetParent === null) return;
    var full = li.innerText?.trim() || "";
    if (!full || full.length > 120) return;
    // "Label: 915" pattern
    var m5a = full.match(/^([A-Za-z][^:]{1,50}?)\s*:\s*([\d,.\s%\/]+)\s*$/);
    if (m5a && /\d/.test(m5a[2])) { addMetric(m5a[1].trim(), m5a[2].trim()); return; }
    // "Label (915)" pattern
    var m5b = full.match(/^([A-Za-z][^(]{1,50}?)\s*\(([\d,.\/%]+)\)\s*$/);
    if (m5b && /\d/.test(m5b[2])) { addMetric(m5b[1].trim(), m5b[2].trim()); return; }
    // Try separate text and number child leaf elements
    var leaves5 = Array.from(li.querySelectorAll("*")).filter(function (s) {
      return s.children.length === 0;
    });
    var lText5 = "", vText5 = "";
    leaves5.forEach(function (s) {
      var t5 = s.innerText?.trim();
      if (!t5) return;
      if (/^[\d,]+(?:\.\d+)?[kKML%]?\s*$/.test(t5)) { if (!vText5) vText5 = t5; }
      else if (!lText5 && t5.length > 1 && t5.length < 60) { lText5 = t5; }
    });
    addMetric(lText5, vText5);
  });

  // ── Strategy 6: Standalone numbers with nearest label ────────
  // Covers bare "1,234" or "₹50K" numbers next to a label element.
  document.querySelectorAll("h1,h2,h3,h4,h5,h6,div,span,p,strong,b").forEach(function (el) {
    if (el.children.length > 0) return;         // leaf nodes only
    if (el.offsetParent === null) return;
    var text = el.innerText?.trim();
    if (!text || text.length > 50) return;
    // Must be a number with optional currency/suffix: 1234, 1,234, ₹50K, 98.5%
    var cleaned = text.replace(/[,.\s%kKMLCrBT]/gi, "").replace(/^[₹$€£]/, "");
    if (!/^\d{2,}$/.test(cleaned)) return;
    var lbl6 =
      el.closest(CARD_SEL)?.querySelector(
        "h1,h2,h3,h4,h5,.card-title,.metric-label,.stat-label,label"
      )?.innerText?.trim() ||
      el.previousElementSibling?.innerText?.trim() ||
      el.nextElementSibling?.innerText?.trim() ||
      el.parentElement?.querySelector("label,span,p,small,[class*='label'],[class*='title']")
        ?.innerText?.trim() || "";
    lbl6 = lbl6.replace(/view details?/gi, "").trim();
    if (lbl6 && lbl6.length > 2 && lbl6.length < 80 && !/^\d/.test(lbl6)) {
      addMetric(lbl6, text);
    }
  });

  // ── Tables — capture ALL rows, no limit ─────────────────
  var tables = [];
  document.querySelectorAll("table").forEach(function (tbl) {
    if (tbl.offsetParent === null) return; // skip hidden tables
    var headers = Array.from(tbl.querySelectorAll("thead th,thead td"))
      .map(function (th) { return th.innerText?.trim(); }).filter(Boolean);
    // Also try first row as header if no thead
    if (headers.length === 0) {
      var firstRow = tbl.querySelector("tr");
      if (firstRow) {
        headers = Array.from(firstRow.querySelectorAll("th,td"))
          .map(function (c) { return c.innerText?.trim(); }).filter(Boolean);
      }
    }
    var rows = Array.from(tbl.querySelectorAll("tbody tr"))
      .map(function (tr) {
        return Array.from(tr.querySelectorAll("td,th")).map(function (td) { return td.innerText?.trim(); });
      })
      .filter(function (row) { return row.some(function (c) { return c; }); });

    if (headers.length > 0 || rows.length > 0) {
      var captionEl = tbl.querySelector("caption");
      var prevEl    = tbl.previousElementSibling;
      var titleEl   = prevEl?.matches?.("h1,h2,h3,h4,h5,.table-title") ? prevEl : null;
      tables.push({
        title: captionEl?.innerText?.trim() || titleEl?.innerText?.trim() || "",
        headers,
        rows,
        total_rows: rows.length,
      });
    }
  });

  // ── Active filters ───────────────────────────────────────
  var filters = [];
  document.querySelectorAll("select").forEach(function (sel) {
    var val = sel.options[sel.selectedIndex]?.text?.trim();
    if (val && val !== "Select" && val !== "--" && val !== "All") filters.push(val);
  });
  document.querySelectorAll(
    ".filter-btn.active,.tab.active,[class*='filter'][class*='active'],[class*='active'][class*='tab'],[class*='period'][class*='active'],[aria-selected='true']"
  ).forEach(function (el) {
    var t = el.innerText?.trim();
    if (t && t.length < 60 && !filters.includes(t)) filters.push(t);
  });

  // ── ALL dropdown options (e.g. B2B Users list) ──────────
  var dropdowns = [];
  document.querySelectorAll("select").forEach(function (sel) {
    // Derive a label from aria-label, nearby <label>, placeholder, name or id
    var label =
      sel.getAttribute("aria-label") ||
      sel.getAttribute("placeholder") ||
      (function () {
        var id = sel.id;
        if (id) {
          var lbl = document.querySelector("label[for='" + id + "']");
          if (lbl) return lbl.innerText?.trim();
        }
        return "";
      })() ||
      sel.closest("[class*='form-group'],[class*='filter-group'],[class*='select-wrap']")
        ?.querySelector("label,span.label,[class*='label']")?.innerText?.trim() ||
      sel.previousElementSibling?.innerText?.trim() ||
      sel.name || sel.id || "";
    label = label.replace(/[*:]/g, "").trim();
    var options = Array.from(sel.options)
      .map(function (o) { return o.text.trim(); })
      .filter(function (t) {
        return t && t.length > 0 &&
          !/^(select|choose|all|--|please select)/i.test(t);
      });
    if (options.length > 1) {
      dropdowns.push({ label: label || "Dropdown", options: options });
    }
  });

  // ════════════════════════════════════════════════════════
  // CHARTS — Chart.js, ApexCharts, ECharts, Highcharts, SVG
  // ════════════════════════════════════════════════════════
  var charts    = [];
  var chartSeen = new Set();

  function pushChart(t, labels, datasets) {
    var key = (t || "") + (labels || []).slice(0, 5).join(",");
    if (!chartSeen.has(key)) {
      chartSeen.add(key);
      charts.push({ title: t || "(chart)", labels: labels || [], datasets: datasets || [] });
    }
  }

  // ── Chart.js — multiple instance access methods ──────────
  try {
    if (window.Chart) {
      document.querySelectorAll("canvas").forEach(function (canvas) {
        try {
          // v3+ official API
          var chart = window.Chart.getChart ? window.Chart.getChart(canvas) : null;
          // older Chart.js stored reference on element
          if (!chart) chart = canvas._chart || canvas.__chartjs__;
          // instance stored in data attribute
          if (!chart && canvas.id) {
            try { chart = window.Chart.instances?.[canvas.id]; } catch (_) {}
          }
          // v2 global instances array
          if (!chart) {
            try {
              var instArr = Object.values(window.Chart.instances || {});
              instArr.forEach(function (inst) {
                if (inst && inst.canvas === canvas) chart = inst;
              });
            } catch (_) {}
          }
          if (!chart) return;

          var t = chart.options?.plugins?.title?.text ||
                  chart.config?.options?.plugins?.title?.text ||
                  canvas.getAttribute("aria-label") || canvas.title || "";
          var labels = chart.data?.labels
            ? Array.from(chart.data.labels).map(String) : [];
          var datasets = (chart.data?.datasets || []).map(function (ds) {
            return { label: ds.label || "", data: (ds.data || []).slice(0, 50) };
          });
          pushChart(t, labels, datasets);
        } catch (_) {}
      });
    }
  } catch (_) {}

  // ── ApexCharts — three different access paths ────────────
  function extractApex(inst) {
    try {
      var opts = inst.opts || inst.w?.config || {};
      var t    = opts.title?.text || inst.w?.config?.title?.text || "";
      var labels = (opts.xaxis?.categories ||
                    inst.w?.globals?.categoryLabels ||
                    inst.w?.globals?.labels || []).map(String);
      var datasets = (opts.series || inst.w?.config?.series || []).map(function (s) {
        var d = Array.isArray(s.data) ? s.data : (Array.isArray(s) ? s : []);
        return { label: s.name || "", data: d.slice(0, 50) };
      });
      pushChart(t, labels, datasets);
    } catch (_) {}
  }
  try {
    if (window.Apex?._chartInstances) {
      Object.values(window.Apex._chartInstances).forEach(extractApex);
    }
  } catch (_) {}
  try {
    if (window.ApexCharts?._chartInstances?.length) {
      window.ApexCharts._chartInstances.forEach(extractApex);
    }
  } catch (_) {}
  try {
    document.querySelectorAll(".apexcharts-canvas").forEach(function (el) {
      try {
        var inst = el._chart || el.__vue__?._chart;
        if (inst) extractApex(inst);
      } catch (_) {}
    });
  } catch (_) {}

  // ── ECharts ──────────────────────────────────────────────
  try {
    if (window.echarts) {
      // Try every DOM element that might hold an echarts instance
      document.querySelectorAll("[_echarts_instance_],[class*='echarts'],[id]").forEach(function (el) {
        try {
          var inst = window.echarts.getInstanceByDom(el);
          if (!inst) return;
          var opt = inst.getOption ? inst.getOption() : null;
          if (!opt) return;
          var t = (opt.title && opt.title[0] && opt.title[0].text) || "";
          var xData = (opt.xAxis && opt.xAxis[0] && opt.xAxis[0].data) || [];
          var labels = xData.map(String);
          var datasets = (opt.series || []).map(function (s) {
            return { label: s.name || "", data: (s.data || []).slice(0, 50) };
          });
          if (labels.length > 0 || datasets.length > 0) pushChart(t, labels, datasets);
        } catch (_) {}
      });
    }
  } catch (_) {}

  // ── Highcharts ───────────────────────────────────────────
  try {
    var hcCharts = (window.Highcharts && window.Highcharts.charts) || [];
    Array.from(hcCharts).forEach(function (hc) {
      if (!hc) return;
      try {
        var t = (hc.title && hc.title.textStr) ||
                (hc.options && hc.options.title && hc.options.title.text) || "";
        var xCats = (hc.xAxis && hc.xAxis[0] && hc.xAxis[0].categories) || [];
        var labels = xCats.map(String);
        var datasets = (hc.series || []).map(function (s) {
          var data = (s.data || []).map(function (p) {
            return (p && typeof p === "object") ? (p.y !== undefined ? p.y : p.value) : p;
          });
          return { label: s.name || "", data: data.slice(0, 50) };
        });
        pushChart(t, labels, datasets);
      } catch (_) {}
    });
  } catch (_) {}

  // ── SVG-based charts ──────────────────────────────────────
  // Works for D3, Google Charts, ApexCharts (SVG mode), Highcharts (SVG), etc.
  document.querySelectorAll("svg").forEach(function (svg) {
    // Skip tiny icons/spinners
    if ((svg.getAttribute("width") || 0) < 60 && (svg.getAttribute("height") || 0) < 60) return;

    var allTexts = Array.from(svg.querySelectorAll("text,tspan"))
      .map(function (t) { return t.textContent?.trim(); })
      .filter(function (t) { return t && t.length > 0 && t.length < 80; });
    if (allTexts.length < 2) return;

    var parent  = svg.closest(
      '[class*="chart"],[class*="graph"],[class*="Chart"],[class*="Graph"],' +
      '.apexcharts-canvas,.highcharts-container,.echarts-for-react'
    ) || svg.parentElement;
    var titleEl = parent?.querySelector("h1,h2,h3,h4,h5,.chart-title,.graph-title,.apexcharts-title");
    var t       = titleEl?.innerText?.trim() ||
                  svg.querySelector(".apexcharts-title-text,title")?.textContent?.trim() ||
                  svg.getAttribute("aria-label") || "";

    // Separate axis labels (dates, categories) from numeric data values
    var xLabels = allTexts.filter(function (s) {
      return /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|q[1-4])/i.test(s) ||
             /^\d{1,2}[\/-]\d{1,2}/.test(s) ||                // "05/16", "16-05"
             /^\d{4}$/.test(s) ||                              // "2024"
             /^\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s) || // "16 May"
             /^(mon|tue|wed|thu|fri|sat|sun)/i.test(s) ||     // weekdays
             (s.length > 2 && s.length < 25 && !/^\d[\d,.%]*$/.test(s)); // non-numeric labels
    });
    var dataVals = allTexts
      .filter(function (s) { return /^[\d,.]+$/.test(s) && s.length < 15; })
      .map(function (s) { return Number(s.replace(/,/g, "")); })
      .filter(function (n) { return !isNaN(n); });

    var labels   = xLabels.length  > 0 ? xLabels  : allTexts.slice(0, 20);
    var datasets = dataVals.length > 0
      ? [{ label: "value", data: dataVals.slice(0, 50) }]
      : [];

    var dedupeKey = t + (allTexts[0] || "");
    if (!chartSeen.has(dedupeKey)) {
      chartSeen.add(dedupeKey);
      charts.push({ title: t || "(chart)", labels: labels, datasets: datasets });
    }
  });

  // ── Recharts / Victory / Nivo (React SVG libs) ───────────
  try {
    document.querySelectorAll("[class*='recharts'],[class*='victory-'],[class*='nivo']").forEach(function (el) {
      var t = el.querySelector("[class*='title'],[class*='heading']")?.innerText?.trim() || "";
      var labelEls = el.querySelectorAll(
        "[class*='x-axis'] text,[class*='xAxis'] text,[class*='tick'] text,[class*='label']"
      );
      var labels = Array.from(labelEls)
        .map(function (e) { return (e.innerText || e.textContent || "").trim(); })
        .filter(function (s) { return s && s.length > 0 && s.length < 30; });
      if ((labels.length > 0 || t) && !chartSeen.has(t + labels[0])) {
        pushChart(t || "(chart)", labels, []);
      }
    });
  } catch (_) {}

  // ── Fallback: canvas / chart containers with titles ───────
  // Always runs (deduped by chartSeen) to capture any remaining charts
  document.querySelectorAll(
    "canvas,[class*='chart'],[class*='graph'],[class*='Chart'],[class*='Graph']"
  ).forEach(function (el) {
    var titleEl =
      el.previousElementSibling?.matches?.("h1,h2,h3,h4,h5,.chart-title") ? el.previousElementSibling :
      el.parentElement?.querySelector("h1,h2,h3,h4,h5,.chart-title");
    var t = titleEl?.innerText?.trim() || el.getAttribute("aria-label") || el.getAttribute("data-title") || "";
    if (t && !chartSeen.has(t)) { chartSeen.add(t); charts.push({ title: t, labels: [], datasets: [] }); }
  });

  // ── Plotly.js ─────────────────────────────────────────────
  try {
    if (window.Plotly) {
      document.querySelectorAll(
        ".plotly,.js-plotly-plot,.plot-container,[class*='plotly']"
      ).forEach(function (el) {
        try {
          var traces = el._fullData || el.data || [];
          var layout = el._fullLayout || el.layout || {};
          var t = (layout.title && (layout.title.text || layout.title)) || "";
          traces.forEach(function (trace) {
            var labels   = (trace.x || trace.labels || []).map(String);
            var dataVals = trace.y || trace.values || trace.z || [];
            pushChart(t || trace.name || "(plotly)", labels,
              [{ label: trace.name || "", data: Array.from(dataVals).slice(0, 50) }]);
          });
        } catch (_) {}
      });
    }
  } catch (_) {}

  // ── D3: read data bound to SVG elements (__data__) ────────
  // D3 attaches the datum directly on the DOM node — we can read it.
  try {
    document.querySelectorAll("svg rect,svg circle,svg path,svg g").forEach(function (el) {
      try {
        var d = el.__data__;
        if (!d || typeof d !== "object") return;
        var label = String(d.label || d.name || d.category || d.key || d.x || "");
        var val   = d.value !== undefined ? d.value :
                    d.y     !== undefined ? d.y     :
                    d.count !== undefined ? d.count : null;
        if (label && val !== null) addMetric(label, String(val));
      } catch (_) {}
    });
  } catch (_) {}

  // ── Strategy 7: data-* attribute metrics ─────────────────
  // Modern dashboards often store metric values in HTML data attributes.
  document.querySelectorAll(
    "[data-value],[data-count],[data-metric],[data-total],[data-amount],[data-stat]"
  ).forEach(function (el) {
    if (el.offsetParent === null) return;
    var value =
      el.getAttribute("data-value")  || el.getAttribute("data-count") ||
      el.getAttribute("data-metric") || el.getAttribute("data-total") ||
      el.getAttribute("data-amount") || el.getAttribute("data-stat") || "";
    if (!value || !/\d/.test(value)) return;
    var label =
      el.getAttribute("data-label") || el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.querySelector("h1,h2,h3,h4,h5,.label,label")?.innerText?.trim() ||
      el.previousElementSibling?.innerText?.trim() ||
      el.parentElement?.querySelector("h1,h2,h3,h4,h5,label")?.innerText?.trim() || "";
    if (!label) label = el.innerText?.trim().split("\n")[0] || "";
    addMetric(label, value);
  });

  // ── Script-tag chart data extraction ─────────────────────
  // Reads labels/data arrays from inline <script> chart initialization code.
  // Works for ANY chart library (Chart.js, ApexCharts, ECharts, custom, etc.)
  // because it parses the raw configuration, not the runtime instance.
  try {
    document.querySelectorAll("script:not([src])").forEach(function (s) {
      var content = s.textContent || "";
      if (content.length < 30 || content.length > 400000) return;

      // Scan for labels/categories arrays
      var labelSets = [];
      var re1 = /(?:labels|categories|xAxisData|xaxis\s*:\s*\{[^}]*categories)\s*:\s*(\[[^\]]{4,2000}\])/g;
      var mm;
      while ((mm = re1.exec(content)) !== null) {
        try {
          var arr = JSON.parse(mm[1]);
          if (Array.isArray(arr) && arr.length > 1) labelSets.push(arr.map(String));
        } catch (_) {}
      }

      // Scan for numeric data arrays
      var dataSets = [];
      var re2 = /(?:^|[,{;\s])data\s*:\s*(\[[^\]]{2,1000}\])/gm;
      while ((mm = re2.exec(content)) !== null) {
        try {
          var arr2 = JSON.parse(mm[1]);
          if (Array.isArray(arr2) && arr2.length > 1 &&
              arr2.every(function (v) { return typeof v === "number"; })) {
            dataSets.push(arr2);
          }
        } catch (_) {}
      }

      if (labelSets.length > 0 || dataSets.length > 0) {
        var lbl  = labelSets[0] || [];
        var dss  = dataSets.map(function (d, i) {
          return { label: "series" + (i + 1), data: d.slice(0, 50) };
        });
        if (lbl.length > 1 || dss.length > 0) pushChart("(script)", lbl, dss);
      }
    });
  } catch (_) {}

  // ── Extra window globals — any object that looks like data ─
  // Scan for window-level variables not in the standard list that
  // contain chart-like or metric-like structures.
  try {
    var EXTRA_PATTERNS = [
      "chartData", "chartsData", "dashboardData", "kpiData", "metricsData",
      "reportData", "analyticsData", "statsData", "summaryData", "widgetData",
    ];
    EXTRA_PATTERNS.forEach(function (key) {
      try {
        var val = window[key];
        if (!val || typeof val !== "object") return;
        // If it's an array of {label,value} objects, pull them as metrics
        if (Array.isArray(val)) {
          val.slice(0, 50).forEach(function (item) {
            if (item && typeof item === "object") {
              var lb = String(item.label || item.name || item.title || item.key || "");
              var vl = item.value !== undefined ? String(item.value) :
                       item.count !== undefined ? String(item.count) : "";
              addMetric(lb, vl);
            }
          });
        }
        // If it's a plain object of key:value pairs
        if (!Array.isArray(val)) {
          Object.keys(val).slice(0, 30).forEach(function (k) {
            var v = val[k];
            if (typeof v === "number" || (typeof v === "string" && /\d/.test(v))) {
              addMetric(k, String(v));
            }
          });
        }
      } catch (_) {}
    });
  } catch (_) {}

  // ── All links on page ────────────────────────────────────
  var links    = [];
  var linkSeen = new Set();
  document.querySelectorAll("a[href]").forEach(function (a) {
    var href = a.href || "";
    var text = (a.innerText?.trim() || a.getAttribute("title") || a.getAttribute("aria-label") || "").substring(0, 100);
    if (!href || href.startsWith("javascript:") || href.startsWith("data:") || href === "#") return;
    var key = href;
    if (!linkSeen.has(key)) {
      linkSeen.add(key);
      links.push({ text, href });
    }
  });

  // ── Sidebar / navigation links (for LLM action suggestions) ──
  var nav_links = [];
  var navSeen   = new Set();
  document.querySelectorAll([
    "nav a[href]",
    "aside a[href]",
    "[class*='sidebar'] a[href]",
    "[class*='nav-menu'] a[href]",
    "[class*='side-menu'] a[href]",
    "[class*='sidenav'] a[href]",
    "[class*='left-menu'] a[href]",
    "[id*='sidebar'] a[href]",
    "[id*='sidenav'] a[href]",
  ].join(",")).forEach(function (a) {
    var href = a.href || "";
    var text = (a.innerText?.trim() || a.getAttribute("title") || a.getAttribute("aria-label") || "");
    if (!href || href === "#" || href.startsWith("javascript:") || href.startsWith("data:")) return;
    text = text.replace(/\s+/g, " ").trim();
    if (text.length < 2 || text.length > 80) return;
    if (!navSeen.has(href)) {
      navSeen.add(href);
      nav_links.push({ text: text, href: href });
    }
  });

  // ── Images ───────────────────────────────────────────────
  var images    = [];
  var imageSeen = new Set();
  document.querySelectorAll("img").forEach(function (img) {
    var src = img.src || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || "";
    var alt = img.alt || img.getAttribute("title") || "";
    if (!src || src.startsWith("data:") || imageSeen.has(src)) return;
    imageSeen.add(src);
    images.push({ src, alt });
  });
  // Also background images from style attributes
  document.querySelectorAll("[style*='background']").forEach(function (el) {
    var style = el.getAttribute("style") || "";
    var m = style.match(/url\(['"]?([^'")\s]+)['"]?\)/);
    if (m && m[1] && !m[1].startsWith("data:") && !imageSeen.has(m[1])) {
      imageSeen.add(m[1]);
      images.push({ src: m[1], alt: el.getAttribute("alt") || el.getAttribute("title") || "" });
    }
  });

  // ── Full visible text ─────────────────────────────────────
  var textParts = [];
  var textSeen  = new Set();
  document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,th,label,span.badge,span.status,[class*='badge'],[class*='status'],[class*='tag']").forEach(function (el) {
    if (el.offsetParent === null) return;
    var t = el.innerText?.trim();
    if (t && t.length > 2 && t.length < 600 && !textSeen.has(t)) {
      textSeen.add(t);
      textParts.push(t);
    }
  });
  var text = textParts.join(" | ").substring(0, 8000);

  // ════════════════════════════════════════════════════════
  // RAW DATA
  // ════════════════════════════════════════════════════════

  // ── Raw HTML (main content area, up to 300 KB) ───────────
  var raw_html = "";
  try {
    var mainEl = document.querySelector(
      "main, #main, #content, #app, #root, .main-content, .dashboard-content, .page-content, [role='main']"
    ) || document.body;
    raw_html = mainEl ? mainEl.innerHTML.substring(0, 300000) : "";
  } catch (_) {}

  // ── Embedded JSON from <script> tags ─────────────────────
  var raw_json = [];
  var rawSeen  = new Set();

  document.querySelectorAll(
    "script[type='application/json'], script[type='application/ld+json'], script[type='text/json']"
  ).forEach(function (s) {
    var content = s.textContent?.trim();
    if (!content || content.length < 5) return;
    var key = content.substring(0, 40);
    if (rawSeen.has(key)) return;
    rawSeen.add(key);
    try {
      raw_json.push({ source: s.type || "application/json", data: JSON.parse(content) });
    } catch (_) {
      raw_json.push({ source: s.type || "application/json", data: content.substring(0, 5000) });
    }
  });

  document.querySelectorAll("script:not([src])").forEach(function (s) {
    var content = s.textContent?.trim() || "";
    if (content.length < 20 || content.length > 200000) return;
    var m = content.match(/window\.(__[A-Z_0-9]+__|[A-Z][A-Z_0-9]+)\s*=\s*(\{[\s\S]{10,})/);
    if (!m) return;
    var varName = m[1];
    var key = "window." + varName;
    if (rawSeen.has(key)) return;
    rawSeen.add(key);
    try {
      var valStr = m[2].replace(/;?\s*$/, "").trim();
      raw_json.push({ source: key, data: JSON.parse(valStr) });
    } catch (_) {
      raw_json.push({ source: key, data: (m[2] || "").substring(0, 3000) });
    }
  });

  var WIN_GLOBALS = [
    "__NEXT_DATA__", "__NUXT__", "__INITIAL_STATE__", "__APP_STATE__",
    "__REDUX_STATE__", "__STORE_STATE__", "__DATA__", "__APP_DATA__",
    "pageData", "dashboardData", "appData", "initialData", "bootstrapData",
    "__PRELOADED_STATE__", "__SERVER_DATA__", "__CONFIG__", "APP_CONFIG",
  ];
  WIN_GLOBALS.forEach(function (key) {
    try {
      var val = window[key];
      if (val === undefined || val === null) return;
      var src = "window." + key;
      if (rawSeen.has(src)) return;
      rawSeen.add(src);
      var serialised = JSON.parse(JSON.stringify(val));
      raw_json.push({ source: src, data: serialised });
    } catch (_) {}
  });

  // ── localStorage ─────────────────────────────────────────
  var local_storage = {};
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var lk = localStorage.key(i);
      var lv = localStorage.getItem(lk);
      try { local_storage[lk] = JSON.parse(lv); } catch (_) { local_storage[lk] = lv; }
    }
  } catch (_) {}

  // ── sessionStorage ───────────────────────────────────────
  var session_storage = {};
  try {
    for (var j = 0; j < sessionStorage.length; j++) {
      var sk = sessionStorage.key(j);
      var sv = sessionStorage.getItem(sk);
      try { session_storage[sk] = JSON.parse(sv); } catch (_) { session_storage[sk] = sv; }
    }
  } catch (_) {}

  return {
    page_title: pageTitle,
    url,
    user_name: userName,
    meta,
    metrics,
    tables,
    filters,
    charts,
    links,
    nav_links,
    dropdowns,
    images,
    text,
    // raw
    raw_html,
    raw_json,
    local_storage,
    session_storage,
  };
}
