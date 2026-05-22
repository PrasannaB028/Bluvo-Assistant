"""
extractor.py — Builds a COMPACT LLM context string from extracted PageData.

WHY BUDGET EXISTS
-----------------
Local LLMs prefill input tokens sequentially before generating a single word.
Sending 20,000+ tokens (full tables, raw JSON, page text) makes the model
appear "slow" even though GPU generation speed is fine.

Token budget breakdown (target total ≤ 3,500 tokens ≈ 14,000 chars):
  System prompt   : ~1,400 tokens  (fixed, in prompts.py)
  Dashboard context:   ~800 tokens  ← this file controls this
  History         :   ~400 tokens  (last 20 turns)
  User question   :    ~50 tokens
  Model response  :  ~850 tokens   (max_tokens=2048 but typical output)
  ─────────────────────────────────
  Total           :  ~3,500 tokens  (well within 8k context window)

PRIORITY ORDER (what the LLM needs most for reasoning)
  1. All metrics          — high signal, compact (label:value pairs)
  2. Active filters       — essential for understanding data scope
  3. Chart labels+data    — trends need numbers, not just titles
  4. Table headers + 15 rows — structure + enough rows to spot patterns
  5. Raw JSON keys        — shape only, no deep nesting
  6. Meaningful localStorage — user role, active permissions
  ✗  Page text            — 95% noise, skipped
  ✗  All links            — no reasoning value
  ✗  Raw HTML             — in temp file, not for LLM
"""

import json
from schemas import PageData

# ── Budget constants ───────────────────────────────────────────────────────────
CTX_BUDGET_CHARS  = 12_000   # hard cap on total context chars sent to LLM
MAX_TABLE_ROWS    = 15       # per table — enough to spot stuck/bad states
MAX_CHART_DATA    = 30       # data points per series
MAX_RAW_BLOCKS    = 4        # embedded JSON blocks
MAX_RAW_KEYS      = 10       # keys shown per block
MAX_RAW_VAL_CHARS = 80       # characters per value in raw blocks
MAX_LS_KEYS       = 12       # localStorage keys
MAX_LS_VAL_CHARS  = 100      # chars per localStorage value

# Analytics keys to skip from storage (zero reasoning value)
_SKIP_STORAGE = {
    "_ga", "ga_", "__utma", "__utmb", "__utmz", "__utmc",
    "amplitude", "mixpanel", "segment", "fbp", "fbc", "_hjid",
    "crisp", "intercom", "hotjar",
}


def _skip_key(k: str) -> bool:
    kl = k.lower()
    return any(kl.startswith(s) for s in _SKIP_STORAGE)


def _row(cells: list[str]) -> str:
    return " | ".join(str(c).strip()[:30] for c in cells)


# ── Context size estimator (printed in debug log) ──────────────────────────────
def estimate_tokens(text: str) -> int:
    """Rough estimate: 1 token ≈ 4 characters for English/mixed content."""
    return len(text) // 4


# ── Main builder ───────────────────────────────────────────────────────────────
def build_context(page_data: PageData) -> str:
    sections: list[tuple[int, str]] = []   # (priority, text)

    title = page_data.page_title or "Unknown Dashboard"

    # ── Header (always included) ───────────────────────────────────────────────
    header_lines = [
        f"DASHBOARD: {title}",
        f"URL: {page_data.url}" if page_data.url else "",
        f"User: {page_data.user_name}" if page_data.user_name else "",
    ]
    header = "\n".join(l for l in header_lines if l)
    sections.append((0, header))

    # ── Active filters (always included) ──────────────────────────────────────
    if page_data.filters:
        sections.append((1, f"Active Filters: {', '.join(page_data.filters)}"))

    # ── ALL Metrics (priority 1 — compact, high signal) ────────────────────────
    if page_data.metrics:
        lines = [f"── METRICS ({len(page_data.metrics)}) ──"]
        for m in page_data.metrics:          # NO CAP — metrics are compact
            lines.append(f"  {m.label}: {m.value}")
        sections.append((2, "\n".join(lines)))

    # ── Charts with labels + data (priority 2) ────────────────────────────────
    if page_data.charts:
        lines = [f"── CHARTS ({len(page_data.charts)}) ──"]
        for ch in page_data.charts:
            cname = ch.title or "(chart)"
            labels   = ch.labels[:MAX_CHART_DATA]
            lines.append(f"\n[{cname}]")
            for ds in ch.datasets:
                dsl  = ds.get("label", "") or "value"
                dsd  = ds.get("data", [])[:MAX_CHART_DATA]
                # Pair labels with data values for clarity (e.g. "May 16: 227, May 17: 193")
                if labels and len(dsd) == len(labels):
                    pairs = ", ".join(f"{labels[i]}: {dsd[i]}" for i in range(len(dsd)))
                    lines.append(f"  {dsl}: {pairs}")
                elif labels and not dsd:
                    lines.append(f"  Labels: {', '.join(str(l) for l in labels)}")
                elif dsd:
                    lines.append(f"  {dsl}: {dsd}")
            # If no datasets but has labels (SVG charts)
            if not ch.datasets and labels:
                lines.append(f"  Values: {', '.join(str(l) for l in labels)}")
        sections.append((3, "\n".join(lines)))

    # ── Tables: headers + first 15 rows (priority 3) ──────────────────────────
    if page_data.tables:
        lines = [f"── TABLES ({len(page_data.tables)}) ──"]
        for tbl in page_data.tables:
            tname    = tbl.title or "(table)"
            total    = len(tbl.rows)
            shown    = min(total, MAX_TABLE_ROWS)
            lines.append(f"\n[{tname}]  — {total} rows total, showing {shown}")
            if tbl.headers:
                lines.append(_row(tbl.headers))
                lines.append("─" * 36)
            for row in tbl.rows[:MAX_TABLE_ROWS]:
                lines.append(_row(row))
            if total > MAX_TABLE_ROWS:
                lines.append(f"  … +{total - MAX_TABLE_ROWS} more rows (see temp/page_data.json for full table)")
        sections.append((4, "\n".join(lines)))

    # ── Embedded JSON — keys + short values only (priority 4) ─────────────────
    if page_data.raw_json:
        useful = [
            b for b in page_data.raw_json
            if isinstance(b.get("data"), (dict, list)) and (
                (isinstance(b["data"], dict) and len(b["data"]) > 1) or
                (isinstance(b["data"], list) and len(b["data"]) > 0)
            )
        ][:MAX_RAW_BLOCKS]

        if useful:
            lines = ["── EMBEDDED DATA ──"]
            for block in useful:
                source = block.get("source", "?")
                bdata  = block.get("data")
                lines.append(f"\n[{source}]")
                if isinstance(bdata, dict):
                    for k, v in list(bdata.items())[:MAX_RAW_KEYS]:
                        try:
                            v_str = json.dumps(v, ensure_ascii=False)[:MAX_RAW_VAL_CHARS]
                        except Exception:
                            v_str = str(v)[:MAX_RAW_VAL_CHARS]
                        lines.append(f"  {k}: {v_str}")
                elif isinstance(bdata, list):
                    lines.append(f"  (array · {len(bdata)} items)")
                    for item in bdata[:4]:
                        try:
                            lines.append(f"  - {json.dumps(item, ensure_ascii=False)[:MAX_RAW_VAL_CHARS]}")
                        except Exception:
                            lines.append(f"  - {str(item)[:MAX_RAW_VAL_CHARS]}")
            sections.append((5, "\n".join(lines)))

    # ── Dropdown options — all select contents (priority 5) ──────────────────
    if getattr(page_data, "dropdowns", None):
        lines = [f"── DROPDOWNS ({len(page_data.dropdowns)}) ──"]
        for dd in page_data.dropdowns[:6]:
            label   = dd.get("label", "Dropdown")
            options = dd.get("options", [])
            # Show up to 50 options; truncate the rest
            shown   = options[:50]
            extra   = len(options) - 50
            opt_str = ", ".join(shown)
            if extra > 0:
                opt_str += f" … +{extra} more"
            lines.append(f"  [{label}]: {opt_str}")
        sections.append((5, "\n".join(lines)))

    # ── Navigation links — for LLM to generate clickable actions (priority 6) ─
    if getattr(page_data, "nav_links", None):
        lines = [f"── NAVIGATION ({len(page_data.nav_links)} pages) ──"]
        for lnk in page_data.nav_links[:30]:
            text = lnk.text if hasattr(lnk, "text") else lnk.get("text", "")
            href = lnk.href if hasattr(lnk, "href") else lnk.get("href", "")
            if text and href:
                lines.append(f"  [{text}]({href})")
        sections.append((6, "\n".join(lines)))

    # ── localStorage — meaningful keys only (priority 7) ──────────────────────
    if page_data.local_storage:
        clean = {k: v for k, v in page_data.local_storage.items() if not _skip_key(k)}
        if clean:
            lines = [f"── LOCAL STORAGE ({len(clean)} keys) ──"]
            for k, v in list(clean.items())[:MAX_LS_KEYS]:
                try:
                    v_str = json.dumps(v, ensure_ascii=False)[:MAX_LS_VAL_CHARS]
                except Exception:
                    v_str = str(v)[:MAX_LS_VAL_CHARS]
                lines.append(f"  {k}: {v_str}")
            sections.append((7, "\n".join(lines)))

    # ── Assemble with hard budget cap ──────────────────────────────────────────
    result_parts: list[str] = []
    used = 0

    for _priority, text in sections:
        chunk_len = len(text)
        if used + chunk_len > CTX_BUDGET_CHARS:
            # Include a truncated version rather than nothing
            remaining = CTX_BUDGET_CHARS - used
            if remaining > 200:
                result_parts.append(text[:remaining] + "\n  … [truncated: context budget reached]")
            break
        result_parts.append(text)
        used += chunk_len

    context = "\n\n".join(result_parts).strip()

    # Print context stats to terminal so developer can see exactly what's sent
    tokens_est = estimate_tokens(context)
    nav_count = len(getattr(page_data, "nav_links",  []))
    dd_count  = len(getattr(page_data, "dropdowns",  []))
    print(
        f"\033[93m[context] {len(context):,} chars  ≈ {tokens_est:,} tokens  "
        f"| metrics={len(page_data.metrics)}  "
        f"tables={len(page_data.tables)}  "
        f"charts={len(page_data.charts)}  "
        f"dropdowns={dd_count}  "
        f"nav={nav_count}  "
        f"raw_blocks={len(page_data.raw_json)}\033[0m"
    )

    return context
