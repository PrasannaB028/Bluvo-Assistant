import json
import re
import llm

ACTION_SYSTEM = """You are an action parser for a browser dashboard automation tool.

Given a user question, decide if it requires a PAGE ACTION (changing a filter, clicking a button, navigating pages) vs just an analysis question.

Return ONLY valid JSON — no explanation, no markdown fences, no <think> tags:

For date/period filters:
{"action": "set_date", "range": "last_7_days"}
{"action": "set_date", "range": "last_30_days"}
{"action": "set_date", "range": "current_month"}
{"action": "set_date", "range": "last_month"}
{"action": "set_date", "range": "today"}

For clicking a button:
{"action": "click", "text": "Export"}
{"action": "click", "text": "Apply"}

For pagination:
{"action": "next_page"}
{"action": "prev_page"}

For analysis/insight questions (no action needed):
{"action": "none"}

Be conservative. Only return an action if the user clearly wants to change a filter, click something, or navigate. Questions like "give me insights", "why is X high", "summarize" → {"action": "none"}."""


def detect_action(question: str, page_title: str = "") -> dict:
    messages = [
        {"role": "system", "content": ACTION_SYSTEM},
        {"role": "user", "content": f"Dashboard: {page_title}\nUser question: {question}"},
    ]
    try:
        raw = llm.get_response(messages)
        raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL).strip()
        match = re.search(r"\{[^{}]+\}", raw, re.DOTALL)
        if match:
            return json.loads(match.group())
    except Exception as e:
        print(f"[actions] detect_action error: {e}")
    return {"action": "none"}


def describe_action(action: dict) -> str:
    a = action.get("action", "none")
    if a == "set_date":
        return f"Setting date filter to: {action.get('range', '').replace('_', ' ')}"
    if a == "click":
        return f"Clicking: {action.get('text', '')}"
    if a == "next_page":
        return "Going to next page"
    if a == "prev_page":
        return "Going to previous page"
    return "No action"
