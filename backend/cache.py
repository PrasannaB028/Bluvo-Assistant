import json
import os
import hashlib
from datetime import datetime, date, timedelta

_CACHE_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "data", "cache")
)
os.makedirs(_CACHE_DIR, exist_ok=True)


def _url_key(url: str) -> str:
    return hashlib.md5(url.encode()).hexdigest()[:12]


def save_snapshot(url: str, page_data: dict) -> None:
    today = date.today().isoformat()
    filename = f"{_url_key(url)}_{today}.json"
    path = os.path.join(_CACHE_DIR, filename)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(
            {
                "url": url,
                "timestamp": datetime.now().isoformat(),
                "data": page_data,
            },
            f,
            indent=2,
        )


def get_snapshots(url: str, max_days: int = 7) -> list[dict]:
    key = _url_key(url)
    cutoff = (date.today() - timedelta(days=max_days)).isoformat()
    results = []

    for fname in os.listdir(_CACHE_DIR):
        if not (fname.startswith(key) and fname.endswith(".json")):
            continue
        try:
            date_part = fname[len(key) + 1 : -5]
            if date_part < cutoff:
                continue
            with open(os.path.join(_CACHE_DIR, fname), encoding="utf-8") as f:
                results.append(json.load(f))
        except Exception:
            continue

    results.sort(key=lambda x: x.get("timestamp", ""), reverse=True)
    return results
