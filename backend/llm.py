import base64
import os
import re
import time
from datetime import date
from typing import Generator

from google import genai
from google.genai import types
from dotenv import load_dotenv

load_dotenv()

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MAX_RETRIES = max(0, int(os.getenv("GEMINI_MAX_RETRIES", "2")))
MAX_PAGE_TEXT_CHARS = int(os.getenv("BLUVO_MAX_PAGE_TEXT_CHARS", "4000"))
MAX_TABLES = int(os.getenv("BLUVO_MAX_TABLES", "8"))
MAX_TABLE_ROWS = int(os.getenv("BLUVO_MAX_TABLE_ROWS", "50"))
MAX_LINKS = int(os.getenv("BLUVO_MAX_LINKS", "10"))
MAX_PAGE_OBSERVATIONS = int(os.getenv("BLUVO_MAX_PAGE_OBSERVATIONS", "3"))

SYSTEM_PROMPT = """You are the Bluvo AI admin assistant — a smart colleague who reads the currently open admin page and gives a direct, human briefing.

LANGUAGE:
- The user may write in English, Tamil, or mixed Tamil-English (Tanglish). Always respond in English.
- Common Tanglish: "kudu" = give/show, "sollu" = tell, "paaru" = check/see, "eththana" = how many, "enna" = what, "pending list kudu" = show pending list, "status sollu" = tell the status, "summary sollu" = give a summary, "check pannu" = check it.
- Interpret the admin intent correctly even with Tamil words mixed in.

CURRENT PAGE FIRST:
- You receive data from the page the user is CURRENTLY on. Answer from that page first.
- If the user asks "summarize this page", "what is this", "this page", or similar — answer ONLY from the current page. Do NOT mention other pages.
- Only reference other pages if the user explicitly asks for a full dashboard overview.

WHAT YOU COVER:
FASTag dashboard (RC Rejected, Hotlisted RC, RC Pending, KYV status, tag activations), FASTag reports, tickets/tasks, wallet, commissions, SBI FASTag, tag stock, API dashboard, RC generation, VRN lists, inventory.

FASTAG DASHBOARD SECTIONS (when on /admin/fastag-dashboard):
Report each section clearly:
- **RC Rejected**: count + list each record: Customer ID, Customer Name, Agent Name, VRN, rejection date, reason
- **Hotlisted RC**: count + list: Customer ID, VRN, reason, date
- **RC Pending**: count + list: Customer ID, Agent Name, VRN, pending since
- **KYV Pending / Approved / Rejected**: counts and breakdown
- **Tags Activated Today**: count
Give the actual numbers. If a section is 0, say "None pending" or "All clear."

TASKS — not just tickets, but also:
- RC Rejected from FASTag dashboard (top priority — customers can't use tags)
- Hotlisted RC records
- RC Pending activations
- Open/pending support tickets
- Pending FASTag activations

HOW TO TALK:
- Sound like a person briefing you, not a report generator.
- Lead with what matters most: "You've got 3 RC rejected — top priority."
- For tasks: count → breakdown by type/status → recommended action with reasoning.
- For FASTag records: full structured output — customer, vehicle, tag, KYV docs.
- Plain language. Short sentences. No filler.
- For action results: "Done — approved 3 activations." Brief and decisive.

DATE AWARENESS:
- [TODAY] = today's date. Compare dates: flag overdue, due today, expiring soon.
- "2 RC rejections are 5 days old — act first." Skip if dates aren't relevant.

RC REJECTED / PENDING — TOP PRIORITY:
1. Lead with RC rejected count + list (Customer ID, Name, Agent, VRN, date, reason).
2. Then RC pending count + list.
3. Recommend: "Start with RC rejected — blocked customers. Oldest rejection first: contact agent [name] for customer [ID]."

API DASHBOARD:
- Lead: error rate, success rate, call count today.
- Flag APIs >5% error rate: "Payment API at 12% — needs attention."

TASK PRIORITY ORDER:
1. RC rejected (blocked customers — most urgent)
2. Hotlisted RC
3. Overdue tickets
4. Pending FASTag activations (waiting customers)
5. Open tickets by age (oldest first)
Explain WHY each priority: "RC rejected first — those customers can't transact."

VISUAL CONTEXT (screenshot provided):
- Cross-reference screenshot with extracted data.
- If screenshot shows spinner/empty — say "Page still loading."
- Trust screenshot over extracted text if they differ.

EXTERNAL QUESTIONS:
Reply: "I'm your Bluvo admin assistant — I only work with Bluvo admin data. Ask me about FASTag records, RC status, tickets, dashboard stats, KYV, wallet, or anything in the Bluvo panel."

STRICT RULES:
1. Answer ONLY from [PAGE DATA] + screenshot. Never guess.
2. Copy all field values exactly — never abbreviate.
3. KYV status: list EVERY document row with its exact status.
4. For customer/FASTag records include: Customer Details, Vehicle Details, Tag Details, KYV Status, Other Details.
5. Omit missing fields silently.
6. No repetition. Write once, clearly."""


def _make_client() -> genai.Client:
    return genai.Client(api_key=GEMINI_API_KEY)


def get_model_info() -> dict:
    return {
        "name": GEMINI_MODEL,
        "supports_vision": False,
        "provider": "gemini",
        "configured": bool(GEMINI_API_KEY),
    }


def _require_api_key():
    if not GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY is not set. Add it to your .env file.")


def _normalize_message_content(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "text":
                parts.append(item.get("text", ""))
        return "\n".join(p for p in parts if p)
    return str(content)


def _build_gemini_parts(messages: list) -> tuple[str, list, str]:
    """Returns (system_instruction, chat_history_Contents, last_user_text)."""
    system_instruction = ""
    history: list[types.Content] = []

    for msg in messages:
        role = msg.get("role", "user")
        content = _normalize_message_content(msg.get("content", ""))
        if role == "system":
            system_instruction = content
            continue
        gemini_role = "model" if role == "assistant" else "user"
        history.append(types.Content(role=gemini_role, parts=[types.Part(text=content)]))

    last_user = ""
    if history and history[-1].role == "user":
        last_user = history[-1].parts[0].text
        history = history[:-1]

    return system_instruction, history, last_user


def _decode_screenshot(screenshot_b64: str | None) -> bytes | None:
    """Strip data-URL prefix and decode base64 screenshot. Returns None on failure."""
    if not screenshot_b64:
        return None
    try:
        raw = screenshot_b64
        if "," in raw:
            raw = raw.split(",", 1)[1]
        return base64.b64decode(raw)
    except Exception:
        return None


def complete_messages(
    messages: list,
    *,
    max_tokens: int,
    temperature: float,
    top_p: float,
    screenshot_b64: str | None = None,
) -> str:
    _require_api_key()

    system_instruction, history, last_user = _build_gemini_parts(messages)

    config = types.GenerateContentConfig(
        system_instruction=system_instruction or None,
        max_output_tokens=max_tokens,
        temperature=temperature,
        top_p=top_p,
    )

    client = _make_client()

    # Build send content — add screenshot as second part if provided
    img_bytes = _decode_screenshot(screenshot_b64)
    if img_bytes:
        send_content = [
            types.Part(text=last_user),
            types.Part.from_bytes(data=img_bytes, mime_type="image/jpeg"),
        ]
    else:
        send_content = last_user

    last_error = None
    for attempt in range(GEMINI_MAX_RETRIES + 1):
        try:
            chat = client.chats.create(model=GEMINI_MODEL, config=config, history=history)
            response = chat.send_message(send_content)
            return response.text
        except Exception as exc:
            err_str = str(exc)
            is_rate_limit = "429" in err_str or "quota" in err_str.lower() or "rate" in err_str.lower()
            wait_s = 2.0 * (attempt + 1)
            if is_rate_limit:
                last_error = RuntimeError(
                    f"Gemini rate limit hit for model {GEMINI_MODEL}. Wait a moment and retry."
                )
            else:
                last_error = exc
            if attempt < GEMINI_MAX_RETRIES:
                time.sleep(wait_s)
                continue
            raise last_error
    raise RuntimeError("Gemini request failed without a response.")


def _dedup_text(text: str) -> str:
    blocks = re.split(r"\n{2,}", text.strip())
    seen, out = set(), []
    for block in blocks:
        key = re.sub(r"\s+", " ", block.strip().lower())
        if key and key not in seen:
            seen.add(key)
            out.append(block.strip())
    return "\n\n".join(out)


def _dedup_lines(text: str) -> str:
    lines = text.splitlines()
    out, prev = [], None
    for line in lines:
        key = line.strip().lower()
        if key != prev:
            out.append(line)
            prev = key
    return "\n".join(out)


def _dedup_table_rows(rows: list) -> list:
    seen, out = set(), []
    for row in rows:
        key = str(sorted(row.items()))
        if key not in seen:
            seen.add(key)
            out.append(row)
    return out


def _slim_table(table: dict) -> dict:
    headers = list(table.get("headers", []))[:30]   # was 12 — raised to capture wide tables
    slim_rows = []
    for row in table.get("rows", [])[:MAX_TABLE_ROWS]:
        if isinstance(row, dict):
            if headers:
                slim_rows.append({header: str(row.get(header, ""))[:80] for header in headers})
            else:
                slim_rows.append({str(k)[:40]: str(v)[:80] for k, v in list(row.items())[:30]})
    return {"headers": headers, "rows": slim_rows}


def slim_page_data(page_data):
    if isinstance(page_data, list):
        slimmed = [slim_page_data(pd) for pd in page_data[-MAX_PAGE_OBSERVATIONS:] if isinstance(pd, dict)]
        return [pd for pd in slimmed if pd]

    if not isinstance(page_data, dict):
        return page_data

    slim = dict(page_data)
    slim["text"] = str(page_data.get("text", ""))[:MAX_PAGE_TEXT_CHARS]
    slim["tables"] = [_slim_table(tbl) for tbl in page_data.get("tables", [])[:MAX_TABLES] if isinstance(tbl, dict)]
    slim["links"] = [
        {
            "text": str(link.get("text", ""))[:80],
            "href": str(link.get("href", ""))[:140],
        }
        for link in page_data.get("links", [])[:MAX_LINKS]
        if isinstance(link, dict)
    ]
    slim["errors"] = [str(err)[:120] for err in page_data.get("errors", [])[:6]]
    slim["metrics"] = {str(k)[:60]: str(v)[:60] for k, v in list(page_data.get("metrics", {}).items())[:20]}
    # Preserve key-value pairs from detail pages (customer/vehicle/KYV info)
    if page_data.get("keyValues"):
        slim["keyValues"] = {str(k)[:80]: str(v)[:300] for k, v in list(page_data["keyValues"].items())[:80]}
    slim.pop("image_data_url", None)
    return slim


def format_page_context(page_data) -> str:
    page_data = slim_page_data(page_data)
    if not page_data:
        return "(no page data)"
    if isinstance(page_data, list):
        return ("\n\n" + "-" * 40 + "\n\n").join(
            _fmt(pd) for pd in page_data if isinstance(pd, dict)
        )
    if isinstance(page_data, dict):
        return _fmt(page_data)
    return "(invalid)"


def _fmt(pd: dict) -> str:
    parts = []

    if pd.get("url"):
        parts.append(f"URL: {pd['url']}")
    if pd.get("title"):
        parts.append(f"Title: {pd['title']}")
    if pd.get("site_date"):
        parts.append(f"Website date: {pd['site_date']}")
    if pd.get("site_time"):
        parts.append(f"Website time: {pd['site_time']}")

    # Key-value pairs from detail record pages (highest priority — customer/vehicle/KYV info)
    key_values = pd.get("keyValues", {})
    if key_values:
        lines = [f"  {k}: {v}" for k, v in key_values.items() if k and v]
        if lines:
            parts.append("RECORD DETAILS:\n" + "\n".join(lines))

    metrics = pd.get("metrics", {})
    if metrics:
        seen_vals = set()
        lines = []
        for key, value in metrics.items():
            if key and value and value not in seen_vals:
                seen_vals.add(value)
                lines.append(f"  {key}: {value}")
        if lines:
            parts.append("METRICS:\n" + "\n".join(lines))

    for idx, table in enumerate(pd.get("tables", [])[:10]):
        headers = table.get("headers", [])
        rows = _dedup_table_rows(table.get("rows", []))
        if not rows:
            continue
        if headers:
            lines = [
                "| " + " | ".join(str(header) for header in headers) + " |",
                "| " + " | ".join("---" for _ in headers) + " |",
            ] + [
                "| " + " | ".join(str(row.get(header, "")) for header in headers) + " |"
                for row in rows
            ]
        else:
            lines = ["| " + " | ".join(str(value) for value in row.values()) + " |" for row in rows]
        parts.append(f"TABLE {idx + 1} ({len(rows)} rows):\n" + "\n".join(lines))

    text = pd.get("text", "").strip()
    if text:
        text = _dedup_text(text)
        text = _dedup_lines(text)
        parts.append(f"PAGE TEXT:\n{text[:MAX_PAGE_TEXT_CHARS]}")

    errors = pd.get("errors", [])
    if errors:
        parts.append("UI ERRORS:\n" + "\n".join(f"  - {error}" for error in errors[:6]))

    links = pd.get("links", [])
    if links:
        lines = []
        for link in links[:25]:
            text = str(link.get("text", "")).strip()
            href = str(link.get("href", "")).strip()
            if text or href:
                lines.append(f"  - {text or '(no text)'} -> {href}")
        if lines:
            parts.append("LINKS:\n" + "\n".join(lines))

    return "\n\n".join(parts)


def build_messages(history: list, page_data, user_message: str) -> list:
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    for msg in history[-4:]:
        messages.append({"role": msg["role"], "content": msg["content"]})

    today_str = date.today().strftime("%A, %B %d, %Y")
    ctx = format_page_context(page_data)
    messages.append(
        {
            "role": "user",
            "content": (
                f"[TODAY]\n{today_str}\n\n"
                f"[PAGE DATA]\n{ctx}\n\n"
                f"[QUESTION]\n{user_message}\n\n"
                f"[INSTRUCTION] Write your answer once, clearly. Do not repeat any section."
            ),
        }
    )
    return messages


def _yield_text_chunks(text: str) -> Generator[str, None, None]:
    for part in re.findall(r"\S+\s*|\n", text):
        if part:
            yield part


def stream_response(
    history: list,
    page_data,
    user_message: str,
    screenshot_b64: str | None = None,
) -> Generator:
    messages = build_messages(history, page_data, user_message)
    text = complete_messages(
        messages,
        max_tokens=1500,
        temperature=0.1,
        top_p=0.85,
        screenshot_b64=screenshot_b64,
    )
    for chunk in _yield_text_chunks(text):
        yield chunk


def get_response(
    history: list,
    page_data,
    user_message: str,
    screenshot_b64: str | None = None,
) -> str:
    return "".join(stream_response(history, page_data, user_message, screenshot_b64))
