import json
import re
from datetime import date
from typing import Any

# Pre-compiled patterns for search detection
_MOBILE_RE = re.compile(r'\b[6-9]\d{9}\b')
_VRN_RE = re.compile(r'\b[A-Z]{2}[\s\-]?\d{1,2}[\s\-]?[A-Z]{1,2}[\s\-]?\d{4}\b', re.IGNORECASE)
_CUST_ID_RE = re.compile(r'\b\d{5,10}\b')

from llm import complete_messages, format_page_context

ADMIN_PAGES = {
    "dashboard": "/admin/dashboard",
    "tickets": "/admin/b2b/tickets",
    "fastag": "/admin/fastag-dashboard",
    "sbi_fastag": "/admin/sbi-fastag/requests",
    "wallet": "/admin/wallet-management",
    "tag_stock": "/admin/tag-stock-management",
    "rc_generation": "/admin/rc-generate",
    "vrn": "/admin/vrnlist",
    "commission": "/admin/commission-summary",
    "api_dashboard": "/admin/api-dashboard",
    "inventory": "/admin/inventory/settings",
    "stock_monitoring": "/admin/stock-monitoring",
    "fastag_reports": "/admin/fastag/reports",
    "rc_kyv": "/admin/fastag/rc-kyv-data-upload",
}

PAGE_LABELS = {k: k.replace("_", " ").title() for k in ADMIN_PAGES}
ALLOWED_ACTION_TYPES = {
    "navigate",
    "click_text",
    "click_row",
    "select_opt",
    "type_text",
    "set_date_range",
    "wait",
    "finish",
}
MAX_TRACE_ITEMS = 8

# Queries explicitly about the CURRENT PAGE — never navigate away
_CURRENT_PAGE_KW = {
    "this page", "current page", "what is this", "this screen",
    "summarize this", "summarize the page", "summary of this page",
    "what's on this", "what is on this", "this tab", "here only",
    # Tamil/Tanglish: "this page give", "tell this", "show this"
    "intha page", "ippo paaru", "this matram", "only this",
}

# FASTag dashboard sections — cards on /admin/fastag-dashboard
_FASTAG_DASHBOARD_KW = {
    "rc rejected", "rejected rc", "hotlisted", "hotlist rc",
    "rc pending", "pending rc", "rc list", "pending activation",
    "tag activated today", "activation today", "tags activated",
    "kyv pending", "kyv rejected", "kyv approved", "kyv count",
    "fastag dashboard", "fastag stats",
}

# Maps each page path to query keywords that indicate "I want THIS page"
_PAGE_CONTENT_MAP: dict[str, list[str]] = {
    "/admin/fastag-dashboard":         ["rc rejected", "rejected rc", "hotlisted",
                                         "rc pending", "pending rc", "pending activation",
                                         "tag activated", "kyv pending", "kyv rejected",
                                         "fastag dashboard", "activation today", "fastag stats"],
    "/admin/b2b/tickets":              ["ticket", "support ticket", "b2b task", "open ticket",
                                         "assigned ticket", "pending ticket"],
    "/admin/fastag/reports":           ["fastag report", "customer search", "find customer",
                                         "vrn search", "tag report"],
    "/admin/wallet-management":        ["wallet", "balance", "recharge"],
    "/admin/commission-summary":       ["commission", "earning", "payout"],
    "/admin/api-dashboard":            ["api", "error rate", "api health"],
    "/admin/fastag/rc-kyv-data-upload":["rc rejected", "rc pending", "rc kyv", "rc status",
                                         "registration certificate"],
    "/admin/dashboard":                ["dashboard overview", "main dashboard"],
}

# Keywords that mean the user wants data from multiple pages
_MULTI_PAGE_KW = {
    "overview", "all", "everything", "this week",
    "tasks", "assign", "my work", "what should", "priorit",
    "how many total", "give me all", "show all", "check all",
    "what to do", "what needs", "overall",
    "workflow", "daily", "briefing", "full report", "task queue",
    "approve all", "reject all", "pending approval",
    "api dashboard", "top priority",
}

# External (non-Bluvo) question detection — block before hitting LLM
_EXTERNAL_KW = {
    "capital of", "president of", "who is", "weather", "cricket", "sports",
    "recipe", "cook", "movie", "song", "stock market", "bitcoin", "forex",
    "python code", "javascript", "write a program", "calculate", "math",
    "translate", "language", "history of", "wikipedia",
}

# Bluvo domain words — if none present in query, it's likely external
_BLUVO_KW = {
    "fastag", "tag", "vrn", "vehicle", "kyv", "kyc", "ticket", "task",
    "wallet", "commission", "balance", "bank", "mobile", "customer", "agent",
    "rc", "stock", "inventory", "api", "dashboard", "report", "sbi",
    "activate", "recharge", "transaction", "pending", "rejected", "approved",
    "completed", "today", "summary", "overview", "assign", "bluvo",
    "chassis", "engine", "serial", "b2b", "request", "application",
    "approve", "reject", "close", "accept", "decline", "open ticket",
    "pending approval", "fastag approval", "workflow", "task queue",
    "rc", "registration certificate", "rc rejected", "rc pending",
    "api dashboard", "api health", "api error", "error rate",
    "hotlisted", "hotlist", "kyv",
    # Tamil/Tanglish terms that appear in Bluvo admin queries
    "kudu", "sollu", "paaru", "eththana", "enna status", "list kudu",
    "pending list", "rejected list", "status sollu", "check pannu",
    "summary sollu", "report kudu", "details kudu",
}

# Workflow action verbs → button labels to look for on the page
_ACTION_VERBS: dict[str, list[str]] = {
    "approve": ["Approve", "Approve All", "Accept", "Accept Request", "Activate"],
    "reject":  ["Reject", "Reject All", "Decline", "Cancel Request"],
    "close":   ["Close", "Close Ticket", "Mark Closed", "Mark as Closed"],
    "complete":["Complete", "Mark Complete", "Mark as Complete", "Done"],
    "assign":  ["Assign", "Assign Task", "Re-assign"],
    "reopen":  ["Reopen", "Re-open"],
    "submit":  ["Submit", "Submit Request"],
    "activate":["Activate", "Activate Tag"],
}


def _is_external_query(query: str) -> bool:
    q = query.lower()
    if any(kw in q for kw in ["hello", "hi", "hey", "help", "what can you", "what are you"]):
        return False
    if any(kw in q for kw in _EXTERNAL_KW):
        return True
    return not any(kw in q for kw in _BLUVO_KW)


def _is_current_page_query(query: str) -> bool:
    """User explicitly asks about the page they are already on — don't navigate."""
    q = query.lower()
    return any(kw in q for kw in _CURRENT_PAGE_KW)


def _current_page_matches_query(query: str, current_url: str) -> bool:
    """Return True when the currently open page already covers the query topic.
    Used to avoid unnecessary navigation when the user is already on the right page."""
    if "bluvo.in" not in current_url:
        return False
    q = query.lower()
    for path, keywords in _PAGE_CONTENT_MAP.items():
        if path in current_url and any(kw in q for kw in keywords):
            return True
    return False


def _is_multi_page_query(query: str) -> bool:
    q = query.lower()
    # Explicit current-page requests are never multi-page
    if _is_current_page_query(query):
        return False
    return any(kw in q for kw in _MULTI_PAGE_KW)


def _required_pages(query: str) -> list[str]:
    q = query.lower()
    pages: list[str] = []

    if any(kw in q for kw in ["ticket", "task", "support", "assign", "b2b",
                               "pending ticket", "open ticket", "close ticket",
                               "approve ticket", "reject ticket"]):
        pages.append(ADMIN_PAGES["tickets"])
    # FASTag dashboard — includes RC Rejected, Hotlisted, RC Pending metric cards
    if any(kw in q for kw in _FASTAG_DASHBOARD_KW) or any(kw in q for kw in [
            "fastag dashboard", "tag activated", "activation",
            "pending activation", "approve activation",
            "fastag approval", "pending approval",
            "approve pending", "approve all"]):
        pages.append(ADMIN_PAGES["fastag"])
    if any(kw in q for kw in ["fastag report", "fastag search", "search mobile",
                               "search customer", "find customer", "find fastag",
                               "fastag record", "kyv status", "kyv"]):
        pages.append(ADMIN_PAGES["fastag_reports"])
    if any(kw in q for kw in ["wallet", "balance", "recharge"]):
        pages.append(ADMIN_PAGES["wallet"])
    if any(kw in q for kw in ["commission", "earning", "payout"]):
        pages.append(ADMIN_PAGES["commission"])
    if any(kw in q for kw in ["sbi",]):
        pages.append(ADMIN_PAGES["sbi_fastag"])
    if any(kw in q for kw in ["stock",]):
        pages.append(ADMIN_PAGES["tag_stock"])
    if any(kw in q for kw in ["api", "error rate", "api dashboard", "api health", "api error"]):
        pages.append(ADMIN_PAGES["api_dashboard"])
    # RC-specific pages
    if any(kw in q for kw in ["rc", "registration certificate", "rc rejected", "rc pending",
                               "rc kyv", "rc status", "rc upload", "rc approved",
                               "rc today", "rc failed", "rejected rc"]):
        pages.append(ADMIN_PAGES["rc_kyv"])
        # Also check fastag_reports for customer-level RC status
        if ADMIN_PAGES["fastag_reports"] not in pages:
            pages.append(ADMIN_PAGES["fastag_reports"])

    # Broad overview / workflow queries → dashboard + tickets + fastag dashboard
    if any(kw in q for kw in ["overview", "summary", "all", "everything", "today", "my work",
                               "what should", "what to do", "what needs", "give me all", "check",
                               "workflow", "task queue", "daily", "briefing", "full report"]):
        for k in ["dashboard", "tickets", "fastag"]:
            p = ADMIN_PAGES[k]
            if p not in pages:
                pages.append(p)

    # Default: dashboard
    if not pages:
        pages.append(ADMIN_PAGES["dashboard"])

    return list(dict.fromkeys(pages))  # preserve order, no duplicates


def plan_pages(query: str) -> list[dict]:
    q = query.lower()
    page_keys = set()

    kw_map = {
        ("task", "ticket", "open", "support", "pending ticket"): ["tickets"],
        ("commission", "earning", "payout"): ["commission"],
        ("wallet", "balance"): ["wallet"],
        ("fastag", "tag activated", "kyv", "rc approved"): ["fastag"],
        ("sbi",): ["sbi_fastag"],
        ("stock",): ["tag_stock"],
        ("api", "error rate"): ["api_dashboard"],
        ("report",): ["fastag_reports"],
        ("rc",): ["rc_generation"],
        ("vrn",): ["vrn"],
        ("inventory",): ["inventory"],
        ("overview", "summary", "dashboard", "all", "everything"): ["dashboard"],
    }
    for keywords, keys in kw_map.items():
        if any(kw in q for kw in keywords):
            page_keys.update(keys)
    if not page_keys:
        page_keys.add("dashboard")

    return [{"key": k, "url": ADMIN_PAGES[k], "label": PAGE_LABELS[k]} for k in page_keys]


def _nav_hint(query: str, current_url: str) -> dict[str, Any] | None:
    if "bluvo.in" not in current_url:
        return None

    # Only fire when the user is on the generic dashboard or an unknown/login page.
    # If already on any specific admin page, the LLM handles navigation — don't interfere.
    on_specific_page = any(
        path in current_url
        for key, path in ADMIN_PAGES.items()
        if key != "dashboard"
    )
    if on_specific_page:
        return None

    q = query.lower()

    # Explicit navigation intent required when on the main dashboard.
    nav_intent_words = [
        "go to", "navigate", "open", "show me", "take me", "visit",
        "tickets", "wallet", "commission", "fastag report", "sbi fastag",
        "tag stock", "api dashboard", "rc generation", "vrn", "inventory",
        "stock monitor", "fastag dashboard",
    ]
    if not any(w in q for w in nav_intent_words):
        return None

    nav_map = {
        ("fastag report", "tag report"): "fastag_reports",
        ("sbi fastag",): "sbi_fastag",
        ("fastag dashboard",): "fastag",
        ("ticket", "support"): "tickets",
        ("wallet",): "wallet",
        ("commission",): "commission",
        ("tag stock", "stock monitor"): "tag_stock",
        ("api dashboard",): "api_dashboard",
        ("rc generation", "rc generat"): "rc_generation",
        ("vrn",): "vrn",
        ("inventory",): "inventory",
    }

    for keywords, page_key in nav_map.items():
        if any(kw in q for kw in keywords):
            target_path = ADMIN_PAGES[page_key]
            if target_path not in current_url:
                return {
                    "kind": "action",
                    "action": {
                        "type": "navigate",
                        "url": target_path,
                        "label": f"Navigating to {PAGE_LABELS[page_key]}",
                    },
                    "reason": f"Opening {PAGE_LABELS[page_key]} as requested.",
                }
    return None


def _filter_hint(query: str, page_actions: dict[str, Any], trace: list[dict[str, Any]]) -> dict[str, Any] | None:
    q = query.lower()
    buttons = [str(b).strip() for b in page_actions.get("buttons", []) if str(b).strip()]
    lowered = [b.lower() for b in buttons]

    def has_btn(text: str) -> bool:
        return any(text.lower() in button for button in lowered)

    # Avoid looping on the same quick filter.
    recent = json.dumps(trace[-3:]).lower()

    if any(w in q for w in ["current month", "this month", "monthly"]) and has_btn("current month"):
        if "current month" not in recent:
            return {
                "kind": "action",
                "action": {"type": "click_text", "text": "Current Month", "label": "Applying Current Month filter"},
                "reason": "The request explicitly asks for this month.",
            }
    if any(w in q for w in ["7 day", "seven day", "past week", "last week", "past 7"]) and (has_btn("7 day") or has_btn("past 7")):
        if "past 7 days" not in recent:
            return {
                "kind": "action",
                "action": {"type": "click_text", "text": "Past 7 Days", "label": "Applying Past 7 Days filter"},
                "reason": "The request explicitly asks for the recent 7-day range.",
            }
    if any(w in q for w in ["today", "today's"]) and has_btn("today"):
        if '"text": "today"' not in recent:
            return {
                "kind": "action",
                "action": {"type": "click_text", "text": "Today", "label": "Applying Today filter"},
                "reason": "The request explicitly asks for today's data.",
            }
    if any(w in q for w in ["3 month", "three month", "90 day", "quarter", "last quarter"]) and has_btn("custom"):
        if "months_back" not in recent:
            return {
                "kind": "action",
                "action": {"type": "set_date_range", "months_back": 3, "label": "Setting 3-month date range"},
                "reason": "The request needs a custom 3-month date range.",
            }
    if any(w in q for w in ["6 month", "six month", "half year"]) and has_btn("custom"):
        if "months_back" not in recent:
            return {
                "kind": "action",
                "action": {"type": "set_date_range", "months_back": 6, "label": "Setting 6-month date range"},
                "reason": "The request needs a custom 6-month date range.",
            }
    if any(w in q for w in ["past 3 day", "3 day", "three day"]) and has_btn("custom"):
        if "days_back" not in recent:
            return {
                "kind": "action",
                "action": {"type": "set_date_range", "days_back": 3, "label": "Setting 3-day date range"},
                "reason": "The request needs a custom 3-day date range.",
            }

    status_map = {
        "incomplete": "INCOMPLETE",
        "pending": "PENDING",
        "failed": "FAILED",
        "open": "OPEN",
        "closed": "CLOSED",
        "complete": "COMPLETE",
    }
    for word, value in status_map.items():
        if word in q and has_btn(value.lower()) and value.lower() not in recent:
            return {
                "kind": "action",
                "action": {"type": "click_text", "text": value, "label": f"Filtering by status: {value}"},
                "reason": f"The request asks for {word} items.",
            }

    return None


def _build_agent_prompt(
    query: str,
    current_url: str,
    page_data: dict[str, Any],
    page_actions: dict[str, Any],
    trace: list[dict[str, Any]],
    step_no: int,
) -> list[dict[str, Any]]:
    today_str = date.today().strftime("%A, %B %d, %Y")

    # Work out which pages are needed and which have been visited
    required = _required_pages(query)
    visited: set[str] = set()
    for t in trace:
        t_url = t.get("url", "")
        for path in ADMIN_PAGES.values():
            if path in t_url:
                visited.add(path)
    # Current page counts as visited
    for path in ADMIN_PAGES.values():
        if path in current_url:
            visited.add(path)

    still_needed = [p for p in required if p not in visited]

    multi_page_note = ""
    if still_needed:
        labels = [next((PAGE_LABELS[k] for k, v in ADMIN_PAGES.items() if v == p), p) for p in still_needed]
        multi_page_note = f"""
PAGES STILL NEEDED (visit EACH before calling finish):
{json.dumps(labels)}
Navigate to the next unvisited page now unless you are in the middle of a search on the current page.
"""

    trace_text = json.dumps(trace[-MAX_TRACE_ITEMS:], ensure_ascii=True, indent=2)
    action_summary = {
        "url": current_url,
        "buttons": page_actions.get("buttons", [])[:50],
        "dateFilters": page_actions.get("dateFilters", [])[:20],
        "inputs": page_actions.get("inputs", [])[:20],
        "selects": page_actions.get("selects", [])[:15],
        "links": page_actions.get("links", [])[:60],
        "menuItems": page_actions.get("menuItems", [])[:50],
        "pagination": page_actions.get("pagination", {}),
        "hasNextPage": page_actions.get("hasNextPage"),
    }

    all_pages_list = json.dumps(
        {PAGE_LABELS[k]: v for k, v in ADMIN_PAGES.items()}, indent=2
    )

    prompt = f"""
You are a complete browser agent for Bluvo's admin panel. Today is {today_str}.

ALL AVAILABLE BLUVO PAGES:
{all_pages_list}

RULES — follow these exactly:

SEARCH QUERIES (mobile number / customer ID / VRN):
1. Navigate to the correct report page first.
2. Type the value into the search input (type_text), then click the Search button.
3. When results appear in a table, CLICK on the first result row value (VRN, name, or ID) to open the full detail record.
4. Read the detail record — it has KYV status, chassis number, engine number, tag serial, document approvals.
5. Call finish only after opening the detail record.

ACTION EXECUTION QUERIES (approve / reject / close / assign / complete):
1. Navigate to the correct page first (FASTag dashboard for activations, tickets page for tasks).
2. If a status filter is needed (e.g., Pending, Open), apply it before acting.
3. Find and click the action button (Approve, Reject, Close, Assign, etc.) on the visible item.
4. If there are multiple items and user asked for "all", repeat the action for each visible item.
5. After executing the action, report what was done and call finish.

OVERVIEW / TASK / PENDING QUERIES:
1. Visit ALL pages listed in "PAGES STILL NEEDED" — collect data from each.
2. Only call finish after all required pages have been visited and data collected.
3. If today's date filter is available (Today / Current Month button), apply it.

DATE FILTERS:
- Apply "Today" filter when user asks about today's data.
- Apply "Current Month" for monthly summaries.
- Use set_date_range for custom ranges.

GENERAL NAVIGATION:
- Use exact "href" from links/menuItems for navigate actions.
- Use exact selector from inputs for type_text.
- Use exact visible text for click_text.
- Only repeat an action if something changed on the page.
- If stuck (same page, same data, 3+ steps): call finish.

RC REJECTED / PENDING QUERIES:
1. Navigate to /admin/fastag/rc-kyv-data-upload first.
2. Apply "Rejected" status filter to see rejected RC records.
3. Extract: Customer ID, Customer Name, Agent Name, VRN, rejection date, reason.
4. Then apply "Pending" filter for pending RC records.
5. Also check tickets for RC-related tasks.
6. Call finish after collecting from both RC KYV and tickets pages.

API DASHBOARD QUERIES:
1. Navigate to /admin/api-dashboard.
2. Read error rates, success rates, call volumes.
3. Note any APIs with elevated error rates.
4. Call finish after reading the dashboard metrics.

ACTION TYPES: navigate | click_text | click_row | select_opt | type_text | set_date_range | wait | finish
{multi_page_note}
USER_QUERY: {query}
STEP: {step_no}
CURRENT_URL: {current_url}

AVAILABLE_ACTIONS:
{json.dumps(action_summary, ensure_ascii=True, indent=2)}

RECENT_TRACE:
{trace_text}

CURRENT_PAGE:
{format_page_context(page_data)}

Return JSON only:
{{"kind":"action"|"finish","reason":"one line","action":{{"type":"...","label":"...","url":"...","text":"...","selector":"...","value":"...","row_index":0}}}}
""".strip()

    return [
        {"role": "system", "content": "You are a precise Bluvo browser agent. Output valid JSON only — no text before or after."},
        {"role": "user", "content": prompt},
    ]


def _extract_json_block(text: str) -> dict[str, Any] | None:
    if not text:
        return None
    text = text.strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        return None
    return None


def _sanitize_decision(decision: dict[str, Any] | None) -> dict[str, Any] | None:
    if not decision:
        return None
    kind = str(decision.get("kind", "")).strip().lower()
    if kind not in {"action", "finish"}:
        return None

    if kind == "finish":
        return {
            "kind": "finish",
            "reason": str(decision.get("reason", "Enough information collected."))[:220],
        }

    action = decision.get("action")
    if not isinstance(action, dict):
        return None
    action_type = str(action.get("type", "")).strip()
    if action_type not in ALLOWED_ACTION_TYPES or action_type == "finish":
        return None

    clean = {"type": action_type}
    for key in ("label", "text", "selector", "value", "url"):
        if isinstance(action.get(key), str) and action.get(key).strip():
            clean[key] = action[key].strip()[:200]
    for key in ("ms", "days_back", "months_back"):
        if isinstance(action.get(key), int):
            clean[key] = action[key]

    if action_type == "navigate":
        target = clean.get("url", "")
        if not target or (not target.startswith("/") and not target.startswith("http")):
            return None
    if action_type == "click_text" and "text" not in clean:
        return None
    if action_type == "click_row":
        clean["row_index"] = int(action.get("row_index", 0))
    if action_type == "type_text" and ("selector" not in clean or "text" not in clean):
        return None
    if action_type == "select_opt" and ("selector" not in clean or "value" not in clean):
        return None
    if action_type == "set_date_range" and "days_back" not in clean and "months_back" not in clean:
        return None
    if action_type == "wait":
        clean["ms"] = max(500, min(int(clean.get("ms", 1500)), 6000))

    return {
        "kind": "action",
        "reason": str(decision.get("reason", "Choosing the next browser step."))[:220],
        "action": clean,
    }


def _inp_selector(inp: dict[str, Any]) -> str | None:
    """Build the best CSS selector for an input dict, with or without pre-computed selector."""
    if inp.get("selector"):
        return inp["selector"]
    if inp.get("id"):
        return f'#{inp["id"]}'
    if inp.get("name"):
        return f'input[name="{inp["name"]}"]'
    ph = str(inp.get("placeholder", "")).strip()
    if ph:
        return f'input[placeholder="{ph}"]'
    return None


def _best_search_selector(page_actions: dict[str, Any]) -> str | None:
    """Find the most likely search/filter input selector on the current page."""
    inputs = page_actions.get("inputs", [])
    priority_keywords = ["mobile", "phone", "search", "customer id", "customer", "id", "number", "vrn", "vehicle"]
    for kw in priority_keywords:
        for inp in inputs:
            if kw in str(inp.get("placeholder", "")).lower():
                sel = _inp_selector(inp)
                if sel:
                    return sel
    # fallback: first input that can produce a selector
    for inp in inputs:
        sel = _inp_selector(inp)
        if sel:
            return sel
    return None


def _search_hint(query: str, page_actions: dict[str, Any], trace: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Auto-fill a search/filter input when the query contains a mobile, VRN, or customer ID."""
    recent = json.dumps(trace[-4:]).lower()
    sel = _best_search_selector(page_actions)
    if not sel:
        return None

    # Mobile number (10-digit Indian)
    m = _MOBILE_RE.search(query)
    if m and m.group(0) not in recent:
        return {
            "kind": "action",
            "action": {"type": "type_text", "selector": sel, "text": m.group(0), "label": f"Entering mobile {m.group(0)}"},
            "reason": f"Typing mobile number {m.group(0)} into the search field.",
        }

    # Vehicle registration number
    v = _VRN_RE.search(query)
    if v:
        vrn = re.sub(r'[\s\-]', '', v.group(0)).upper()
        if vrn.lower() not in recent:
            return {
                "kind": "action",
                "action": {"type": "type_text", "selector": sel, "text": vrn, "label": f"Entering VRN {vrn}"},
                "reason": f"Typing vehicle number {vrn} into the search field.",
            }

    # Customer ID (only when explicitly requested)
    q = query.lower()
    if any(kw in q for kw in ["customer id", "cust id", "customer no", "customer number"]):
        cid = _CUST_ID_RE.search(query)
        if cid and cid.group(0) not in recent:
            return {
                "kind": "action",
                "action": {"type": "type_text", "selector": sel, "text": cid.group(0), "label": f"Entering customer ID {cid.group(0)}"},
                "reason": f"Typing customer ID {cid.group(0)} into the search field.",
            }

    return None


def _action_execution_hint(
    query: str,
    page_actions: dict[str, Any],
    trace: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """When the user explicitly asks to approve/reject/close/assign, click the matching button."""
    q = query.lower()
    matched_verb = next((v for v in _ACTION_VERBS if v in q), None)
    if not matched_verb:
        return None

    buttons = [str(b).strip() for b in page_actions.get("buttons", [])]
    lowered = [b.lower() for b in buttons]
    recent = json.dumps(trace[-3:]).lower()

    for label in _ACTION_VERBS[matched_verb]:
        for i, btn_lower in enumerate(lowered):
            if label.lower() in btn_lower and label.lower() not in recent:
                return {
                    "kind": "action",
                    "action": {
                        "type": "click_text",
                        "text": buttons[i],
                        "label": f"Executing: {buttons[i]}",
                    },
                    "reason": f"Clicking '{buttons[i]}' to {matched_verb} as requested.",
                }
    return None


def _click_search_hint(page_actions: dict[str, Any], trace: list[dict[str, Any]]) -> dict[str, Any] | None:
    """After a type_text action, click the Search button if visible."""
    if not trace:
        return None
    last_action = trace[-1].get("action", {})
    if last_action.get("type") != "type_text":
        return None
    buttons = [str(b).strip() for b in page_actions.get("buttons", [])]
    for btn in buttons:
        if btn.lower() in ("search", "find", "go", "apply", "submit"):
            return {
                "kind": "action",
                "action": {"type": "click_text", "text": btn, "label": f"Clicking '{btn}' to run search"},
                "reason": "Running search after entering the search term.",
            }
    return None


def _llm_agent_decision(
    query: str,
    current_url: str,
    page_data: dict[str, Any],
    page_actions: dict[str, Any],
    trace: list[dict[str, Any]],
    step_no: int,
    screenshot_b64: str | None = None,
) -> dict[str, Any] | None:
    messages = _build_agent_prompt(query, current_url, page_data, page_actions, trace, step_no)
    text = complete_messages(
        messages,
        max_tokens=350,
        temperature=0.1,
        top_p=0.9,
        screenshot_b64=screenshot_b64,
    )
    return _sanitize_decision(_extract_json_block(text))


def _unvisited_page_hint(
    query: str,
    current_url: str,
    trace: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """For multi-page queries, navigate to the next required page not yet visited."""
    if not _is_multi_page_query(query):
        return None
    if "bluvo.in" not in current_url:
        return None

    # Don't fire immediately after a navigate — let the agent read the current page first
    if trace:
        last_action = trace[-1].get("action", {})
        if last_action.get("type") == "navigate":
            return None

    # Check which pages still need visiting
    required = _required_pages(query)
    visited: set[str] = set()
    for t in trace:
        t_url = t.get("url", "")
        for path in ADMIN_PAGES.values():
            if path in t_url:
                visited.add(path)
    for path in ADMIN_PAGES.values():
        if path in current_url:
            visited.add(path)

    for page_path in required:
        if page_path not in visited:
            label = next((PAGE_LABELS[k] for k, v in ADMIN_PAGES.items() if v == page_path), page_path)
            return {
                "kind": "action",
                "action": {
                    "type": "navigate",
                    "url": page_path,
                    "label": f"Collecting data from {label}",
                },
                "reason": f"Visiting {label} to collect data for complete answer.",
            }
    return None


def _after_search_hint(
    current_url: str,
    page_data: dict[str, Any],
    trace: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """After clicking Search and getting result rows, click into the first record for full details."""
    if not trace:
        return None

    # Only fire right after clicking a search/submit button
    last_action = trace[-1].get("action", {})
    if last_action.get("type") != "click_text":
        return None
    if last_action.get("text", "").lower() not in ("search", "find", "go", "apply", "submit"):
        return None

    # Must be on the fastag reports page (not already in a detail view)
    fastag_path = ADMIN_PAGES["fastag_reports"]
    if fastag_path not in current_url:
        return None

    # Must have search result rows
    tables = page_data.get("tables", [])
    if not tables:
        return None

    # Prefer keys likely to be clickable cell text in the result row
    click_key_priority = [
        "Vehicle No", "VRN", "Vehicle Number", "Registration No",
        "Customer Name", "Name",
        "Customer ID", "Customer Id", "Cust ID",
        "Mobile", "Mobile No", "Mobile Number",
        "Tag Serial", "Tag ID",
    ]

    for table in tables:
        rows = table.get("rows", [])
        if not rows:
            continue
        first_row = rows[0]
        for key in click_key_priority:
            val = str(first_row.get(key, "")).strip()
            if val and val not in ("-", "N/A", ""):
                return {
                    "kind": "action",
                    "action": {
                        "type": "click_text",
                        "text": val,
                        "label": f"Opening full record for {val}",
                    },
                    "reason": f"Clicking '{val}' to open the complete detail record with KYV status and vehicle information.",
                }
        # Fallback: click the first row directly
        return {
            "kind": "action",
            "action": {
                "type": "click_row",
                "row_index": 0,
                "label": "Opening first search result for full details",
            },
            "reason": "Clicking the first result row to load complete customer and KYV details.",
        }

    return None


def _rc_nav_hint(query: str, current_url: str) -> dict[str, Any] | None:
    """Navigate to RC KYV page when RC rejected/pending query detected."""
    if "bluvo.in" not in current_url:
        return None
    rc_path = ADMIN_PAGES["rc_kyv"]
    if rc_path in current_url:
        return None
    q = query.lower()
    if any(kw in q for kw in ["rc rejected", "rc pending", "rc today", "rejected rc",
                               "rc status", "rc kyv", "registration certificate"]):
        return {
            "kind": "action",
            "action": {
                "type": "navigate",
                "url": rc_path,
                "label": "Navigating to RC KYV Data page",
            },
            "reason": "Opening RC KYV page to check rejected/pending RC registrations.",
        }
    return None


def _fastag_report_nav_hint(query: str, current_url: str) -> dict[str, Any] | None:
    """Navigate to FASTag reports from ANY Bluvo page when mobile/customer ID + FASTag context detected."""
    if "bluvo.in" not in current_url:
        return None
    fastag_path = ADMIN_PAGES["fastag_reports"]
    if fastag_path in current_url:
        return None
    q = query.lower()
    has_fastag = any(kw in q for kw in [
        "fastag report", "fastag search", "tag report",
        "search fastag", "fastag data", "fastag details",
        "fastag customer", "fastag records", "fastag info",
    ])
    has_id = bool(_MOBILE_RE.search(query)) or any(
        kw in q for kw in ["customer id", "cust id", "customer number", "customer no"]
    )
    if has_fastag and has_id:
        return {
            "kind": "action",
            "action": {
                "type": "navigate",
                "url": fastag_path,
                "label": "Navigating to FASTag Reports",
            },
            "reason": "Moving to FASTag Reports page to search for the requested customer.",
        }
    return None


def choose_next_step(
    query: str,
    current_url: str,
    page_data: dict[str, Any],
    page_actions: dict[str, Any],
    trace: list[dict[str, Any]] | None = None,
    step_no: int = 1,
    screenshot_b64: str | None = None,
) -> dict[str, Any]:
    trace = trace or []

    # Block external (non-Bluvo) questions immediately
    if step_no == 1 and _is_external_query(query):
        return {
            "kind": "finish",
            "reason": "External question — not Bluvo data.",
            "_external": True,
        }

    if step_no == 1:
        # Explicit "this page / summarize this" — answer from current page immediately
        if _is_current_page_query(query):
            return {"kind": "finish", "reason": "Summarising the currently open page as requested."}

        # Already on the right page with data — answer directly without navigating
        has_page_data = bool(
            page_data.get("tables") or page_data.get("metrics") or page_data.get("keyValues")
        )
        if has_page_data and _current_page_matches_query(query, current_url):
            return {"kind": "finish", "reason": "Current page already has the relevant data."}

        rc_nav = _rc_nav_hint(query, current_url)
        if rc_nav:
            return rc_nav
        ft_nav = _fastag_report_nav_hint(query, current_url)
        if ft_nav:
            return ft_nav
        nav = _nav_hint(query, current_url)
        if nav:
            return nav

    # Every step: apply date/status filters if needed and not already done
    filt = _filter_hint(query, page_actions, trace)
    if filt:
        return filt

    # Every step: type a mobile/VRN/customer ID into any visible search input
    srch = _search_hint(query, page_actions, trace)
    if srch:
        return srch

    # On every step: if user requested an action (approve/reject/close), execute it
    action_exec = _action_execution_hint(query, page_actions, trace)
    if action_exec:
        return action_exec

    # On every step: if we just typed something, click Search next
    click_srch = _click_search_hint(page_actions, trace)
    if click_srch:
        return click_srch

    # On every step: if Search was just clicked and results appeared, open the detail record
    after_srch = _after_search_hint(current_url, page_data, trace)
    if after_srch:
        return after_srch

    # On every step: for multi-page queries, navigate to next unvisited required page
    unvisited = _unvisited_page_hint(query, current_url, trace)
    if unvisited:
        return unvisited

    decision = _llm_agent_decision(query, current_url, page_data, page_actions, trace, step_no, screenshot_b64)
    if decision:
        return decision

    return {"kind": "finish", "reason": "No safe next action was found. Answer from the current page."}
