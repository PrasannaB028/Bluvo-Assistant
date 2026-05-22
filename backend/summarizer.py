from prompts import SYSTEM_PROMPT
from schemas import HistoryMessage


def format_snapshots(snapshots: list[dict]) -> str:
    """Format historical snapshots for trend comparison."""
    if not snapshots:
        return ""
    parts = ["── HISTORICAL SNAPSHOTS ──"]
    for snap in snapshots[:3]:
        ts      = snap.get("timestamp", "")[:10]
        data    = snap.get("data", {})
        metrics = data.get("metrics", [])
        if not metrics:
            continue
        parts.append(f"\n[Snapshot: {ts}]")
        for m in metrics[:20]:
            label = m.get("label", "")
            value = m.get("value", "")
            if label:
                parts.append(f"  {label}: {value}")
    return "\n".join(parts)


def build_messages(
    question: str,
    context: str,
    history: list[HistoryMessage],
    snapshots: list[dict] | None = None,
) -> list[dict]:

    messages: list[dict] = [{"role": "system", "content": SYSTEM_PROMPT}]

    # Include last 6 turns of history (keeps prefill short for local model)
    for msg in history[-6:]:
        role = "user" if msg.role == "user" else "assistant"
        messages.append({"role": role, "content": msg.content})

    # Build the user turn — context goes here, not in system
    user_parts: list[str] = []

    if context:
        user_parts.append(context)
        user_parts.append("── END DASHBOARD DATA ──")

    if snapshots:
        historical = format_snapshots(snapshots)
        if historical:
            user_parts.append(historical)

    user_parts.append(question)

    messages.append({"role": "user", "content": "\n\n".join(user_parts)})

    return messages
