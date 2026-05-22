"""
printer.py — Terminal display + temp-file persistence for extracted page data.

Every ingest call:
  1. Prints a full structured + raw-data report to stdout.
  2. Overwrites  temp/page_data.json   (full JSON payload).
  3. Overwrites  temp/page_raw.html    (raw HTML of the page).
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path

# ── Paths ──────────────────────────────────────────────────────────────────────
TEMP_DIR      = Path(__file__).parent.parent / "temp"
TEMP_JSON     = TEMP_DIR / "page_data.json"
TEMP_HTML     = TEMP_DIR / "page_raw.html"

# ── Enable ANSI on Windows ─────────────────────────────────────────────────────
if sys.platform == "win32":
    os.system("color")

# ── ANSI palette ───────────────────────────────────────────────────────────────
R   = "\033[0m"
B   = "\033[1m"
DIM = "\033[2m"
CY  = "\033[96m"
GR  = "\033[92m"
YL  = "\033[93m"
BL  = "\033[94m"
MG  = "\033[95m"
RD  = "\033[91m"
W   = 72


def _bar(ch="═"):  return CY + ch * W + R
def _sub(ch="─"):  return DIM + ch * W + R
def _sec(title):   return f"\n  {B}{GR}{title}{R}"
def _raw(title):   return f"\n  {B}{MG}{title}{R}"   # magenta for raw sections


# ── Terminal printer ───────────────────────────────────────────────────────────
def print_extracted(data: dict) -> None:
    ts      = datetime.now().strftime("%Y-%m-%d  %H:%M:%S")
    url     = data.get("url")       or "—"
    title   = data.get("page_title") or "—"
    user    = data.get("user_name",  "")
    meta    = data.get("meta",       {})
    metrics = data.get("metrics",    [])
    charts  = data.get("charts",     [])
    tables  = data.get("tables",     [])
    filters = data.get("filters",    [])
    links   = data.get("links",      [])
    images  = data.get("images",     [])
    text    = data.get("text",       "")

    # raw fields
    raw_html        = data.get("raw_html",        "")
    raw_json        = data.get("raw_json",         [])
    local_storage   = data.get("local_storage",    {})
    session_storage = data.get("session_storage",  {})

    # ── Header ────────────────────────────────────────────────────────────────
    print()
    print(_bar())
    print(f"  {B}BLUVO AI  ·  PAGE EXTRACTED{R}   {DIM}{ts}{R}")
    print(_bar())
    print(f"  {YL}URL      {R}: {url}")
    print(f"  {YL}TITLE    {R}: {title}")
    if user:
        print(f"  {YL}USER     {R}: {user}")
    if meta.get("description"):
        print(f"  {YL}META DESC{R}: {meta['description'][:110]}")
    if meta.get("keywords"):
        print(f"  {YL}KEYWORDS {R}: {meta['keywords'][:110]}")
    if meta:
        other = {k: v for k, v in meta.items() if k not in ("description", "keywords")}
        for k, v in list(other.items())[:5]:
            print(f"  {DIM}meta:{k:<10}{R}: {str(v)[:80]}")
    print(_sub())

    # ══ STRUCTURED DATA ═══════════════════════════════════════════════════════

    # Metrics
    if metrics:
        print(_sec(f"METRICS  ({len(metrics)})"))
        for m in metrics:
            lbl = (m.get("label") or "").ljust(36)
            val = (m.get("value") or "")
            print(f"    {CY}{lbl}{R}  {B}{val}{R}")
    else:
        print(_sec("METRICS  (0)"))
        print(f"    {DIM}(none found){R}")

    # Charts
    if charts:
        print(_sec(f"CHARTS / GRAPHS  ({len(charts)})"))
        for i, ch in enumerate(charts, 1):
            t        = ch.get("title")    or "(untitled)"
            labels   = ch.get("labels",   [])
            datasets = ch.get("datasets", [])
            print(f"\n    {YL}▸ [{i}] {t}{R}")
            if labels:
                print(f"       Labels   : {', '.join(str(x) for x in labels[:25])}")
            for ds in datasets:
                dsl = ds.get("label", "series")
                dsd = ds.get("data",  [])[:25]
                print(f"       {dsl:<18}: {dsd}")

    # Tables — all rows
    if tables:
        print(_sec(f"TABLES  ({len(tables)})"))
        for i, tbl in enumerate(tables, 1):
            t       = tbl.get("title")   or "(untitled)"
            headers = tbl.get("headers", [])
            rows    = tbl.get("rows",    [])
            print(f"\n    {YL}▸ [{i}] {t}  —  {len(rows)} rows{R}")
            if headers:
                header_line = "  |  ".join(h[:18] for h in headers)
                print(f"       {DIM}{header_line}{R}")
                print(f"       {DIM}{'─' * min(60, len(header_line))}{R}")
            for row in rows[:10]:
                print(f"       {'  |  '.join(str(c)[:18] for c in row)}")
            if len(rows) > 10:
                print(f"       {DIM}… +{len(rows) - 10} more rows{R}")

    # Filters
    if filters:
        print(_sec("ACTIVE FILTERS"))
        print(f"    {', '.join(filters)}")

    # Links
    if links:
        print(_sec(f"LINKS  ({len(links)})"))
        for lnk in links[:30]:
            txt  = (lnk.get("text") or "").strip()[:42].ljust(44)
            href = (lnk.get("href") or "")[:88]
            print(f"    {DIM}{txt}{R}  →  {BL}{href}{R}")
        if len(links) > 30:
            print(f"    {DIM}… +{len(links) - 30} more links{R}")

    # Images
    if images:
        print(_sec(f"IMAGES  ({len(images)})"))
        for img in images[:15]:
            src = (img.get("src") or "")[:88]
            alt = (img.get("alt") or "img")[:28]
            print(f"    {DIM}[{alt}]{R}  {src}")
        if len(images) > 15:
            print(f"    {DIM}… +{len(images) - 15} more images{R}")

    # Page text
    if text:
        print(_sec("PAGE TEXT (preview)"))
        print(f"    {DIM}{text[:500].replace(chr(10), ' ')}…{R}")

    # ══ RAW DATA ══════════════════════════════════════════════════════════════
    print()
    print(_bar("─"))
    print(f"  {B}{MG}RAW DATA{R}")
    print(_bar("─"))

    # Embedded JSON blocks (script tags + window globals)
    if raw_json:
        print(_raw(f"EMBEDDED JSON / WINDOW GLOBALS  ({len(raw_json)} blocks)"))
        for i, block in enumerate(raw_json, 1):
            source  = block.get("source", "unknown")
            payload = block.get("data")
            if isinstance(payload, (dict, list)):
                preview = json.dumps(payload, ensure_ascii=False)[:300]
            else:
                preview = str(payload)[:300]
            print(f"\n    {MG}[{i}] {YL}{source}{R}")
            # Pretty-print first level keys if dict
            if isinstance(payload, dict):
                keys = list(payload.keys())[:12]
                print(f"       Keys     : {', '.join(str(k) for k in keys)}")
            elif isinstance(payload, list):
                print(f"       Array len: {len(payload)}")
            print(f"       Preview  : {DIM}{preview}{R}")
    else:
        print(_raw("EMBEDDED JSON  (none found)"))

    # localStorage
    if local_storage:
        print(_raw(f"localStorage  ({len(local_storage)} keys)"))
        for k, v in list(local_storage.items())[:20]:
            v_str = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
            print(f"    {CY}{str(k):<28}{R}  {DIM}{v_str[:80]}{R}")
        if len(local_storage) > 20:
            print(f"    {DIM}… +{len(local_storage) - 20} more keys{R}")
    else:
        print(_raw("localStorage  (empty)"))

    # sessionStorage
    if session_storage:
        print(_raw(f"sessionStorage  ({len(session_storage)} keys)"))
        for k, v in list(session_storage.items())[:20]:
            v_str = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
            print(f"    {CY}{str(k):<28}{R}  {DIM}{v_str[:80]}{R}")
        if len(session_storage) > 20:
            print(f"    {DIM}… +{len(session_storage) - 20} more keys{R}")
    else:
        print(_raw("sessionStorage  (empty)"))

    # Raw HTML summary
    html_bytes = len(raw_html.encode("utf-8")) if raw_html else 0
    print(_raw(f"RAW HTML  ({html_bytes:,} bytes)"))
    if raw_html:
        print(f"    {DIM}Saved → {TEMP_HTML}{R}")
        print(f"    {DIM}Preview: {raw_html[:200].replace(chr(10), ' ')}…{R}")
    else:
        print(f"    {DIM}(not captured){R}")

    # ── Footer ─────────────────────────────────────────────────────────────────
    print()
    print(_sub())
    print(f"  {GR}JSON FILE {R}: {TEMP_JSON}")
    print(f"  {GR}HTML FILE {R}: {TEMP_HTML}")
    print(_bar())
    print()
    sys.stdout.flush()


# ── Save temp files (overwrite on every call) ──────────────────────────────────
def save_temp(data: dict) -> str:
    TEMP_DIR.mkdir(parents=True, exist_ok=True)

    # ── page_data.json — full structured + raw payload ────────────────────────
    payload = {
        "extracted_at": datetime.now().isoformat(),
        **data,
    }
    TEMP_JSON.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, default=str),
        encoding="utf-8",
    )

    # ── page_raw.html — raw HTML only ─────────────────────────────────────────
    raw_html = data.get("raw_html", "")
    if raw_html:
        TEMP_HTML.write_text(raw_html, encoding="utf-8")
    else:
        TEMP_HTML.write_text(
            f"<!-- No raw HTML captured — extracted at {datetime.now().isoformat()} -->\n",
            encoding="utf-8",
        )

    return str(TEMP_JSON)
