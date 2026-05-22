import re
import json
import llm
from prompts import SUGGESTIONS_PROMPT


def get_suggestions(context: str) -> list[str]:
    fallback = [
        "Summarize this dashboard",
        "What needs my attention today?",
        "Show key operational metrics",
    ]

    if not context:
        return fallback

    messages = [
        {"role": "system", "content": SUGGESTIONS_PROMPT},
        {"role": "user", "content": context[:2500]},
    ]

    try:
        raw = llm.get_response(messages)
        raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL).strip()
        match = re.search(r"\[.*?\]", raw, re.DOTALL)
        if match:
            suggestions = json.loads(match.group())
            if isinstance(suggestions, list) and suggestions:
                return [str(s)[:60] for s in suggestions[:3]]
    except Exception as e:
        print(f"[suggestions] error: {e}")

    return fallback
