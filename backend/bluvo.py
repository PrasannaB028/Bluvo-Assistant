import json
import re
from pathlib import Path
from typing import Any

import httpx
from bs4 import BeautifulSoup

_SETTINGS_FILE = Path(__file__).parent / "bluvo_config.json"
_FASTAG_RE = re.compile(
    r"mobile|phone|vrn|vehicle|tag|customer|status|balance|kyc|bank|activation|serial|wallet|class",
    re.IGNORECASE,
)

_settings: dict[str, str] = {
    "base_url": "",
    "cookie": "",
    "bearer": "",
    "search_api": "",
}


def _load() -> None:
    if _SETTINGS_FILE.exists():
        try:
            data = json.loads(_SETTINGS_FILE.read_text(encoding="utf-8"))
            for k in _settings:
                if k in data:
                    _settings[k] = str(data[k])
        except Exception:
            pass


_load()


def get_settings() -> dict[str, str]:
    return dict(_settings)


def update_settings(data: dict) -> None:
    for k in _settings:
        if k in data:
            _settings[k] = str(data[k]).strip()
    _SETTINGS_FILE.write_text(json.dumps(_settings, indent=2), encoding="utf-8")


def _base() -> str:
    return _settings["base_url"].rstrip("/")


def _headers() -> dict[str, str]:
    h = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
    }
    if _settings["cookie"]:
        h["Cookie"] = _settings["cookie"]
    if _settings["bearer"]:
        h["Authorization"] = f"Bearer {_settings['bearer']}"
    return h


def _json_headers() -> dict[str, str]:
    h = _headers()
    h["Accept"] = "application/json"
    h["Content-Type"] = "application/json"
    return h


async def test_connection() -> dict[str, Any]:
    base = _base()
    if not base:
        return {"ok": False, "error": "Base URL not configured. Open Settings."}
    if not (_settings["cookie"] or _settings["bearer"]):
        return {"ok": False, "error": "No authentication set. Add cookie or bearer token in Settings."}
    async with httpx.AsyncClient(headers=_headers(), follow_redirects=True, timeout=10.0) as client:
        try:
            resp = await client.get(f"{base}/admin/dashboard")
        except Exception as e:
            return {"ok": False, "error": str(e)}
    if resp.status_code == 200:
        return {"ok": True}
    if resp.status_code in (401, 403):
        return {"ok": False, "error": "Authentication failed. Check your credentials."}
    return {"ok": False, "error": f"Bluvo returned HTTP {resp.status_code}."}


async def search_fastag(search_type: str, value: str) -> dict[str, Any]:
    base = _base()
    if not base:
        return {"error": "Bluvo base URL not configured. Open Settings."}
    if not (_settings["cookie"] or _settings["bearer"]):
        return {"error": "No authentication configured. Add credentials in Settings."}

    param = "mobile" if search_type == "mobile" else "customer_id"
    search_path = _settings["search_api"] or "/admin/fastag/reports"

    async with httpx.AsyncClient(headers=_headers(), follow_redirects=True, timeout=20.0) as client:
        # Strategy 1: GET with query param (server-rendered pages)
        try:
            resp = await client.get(f"{base}{search_path}", params={param: value})
            if resp.status_code in (401, 403):
                return {"error": "Authentication failed. Update credentials in Settings."}
            if resp.status_code == 200:
                ct = resp.headers.get("content-type", "")
                if "json" in ct:
                    records = _from_json(resp.json())
                    if records:
                        return {"records": records, "count": len(records)}
                else:
                    soup = BeautifulSoup(resp.text, "html.parser")
                    records = _from_html(soup)
                    if records:
                        return {"records": records, "count": len(records)}
        except Exception:
            pass

        # Strategy 2: JSON API endpoints (React SPA pattern)
        json_paths = [
            "/api/admin/fastag/search",
            "/api/fastag/search",
            "/api/admin/fastag-reports/search",
            "/api/v1/fastag/search",
            "/api/admin/fastag/reports",
        ]
        payload = {param: value, "search": value, "query": value}
        for path in json_paths:
            for method in ("post", "get"):
                try:
                    if method == "post":
                        resp = await client.post(f"{base}{path}", json=payload, headers=_json_headers())
                    else:
                        resp = await client.get(f"{base}{path}", params=payload, headers=_json_headers())
                    if resp.status_code == 200:
                        records = _from_json(resp.json())
                        if records:
                            return {"records": records, "count": len(records)}
                except Exception:
                    continue

    return {
        "records": [],
        "count": 0,
        "note": (
            "No records found. Bluvo may use client-side rendering (React) which requires "
            "a browser to load data via JavaScript. Try configuring the exact JSON API "
            "endpoint in Settings → FASTag Search API Path."
        ),
    }


async def fetch_page(path_or_url: str) -> dict[str, Any]:
    base = _base()
    if not base:
        return {"error": "Bluvo base URL not configured. Open Settings."}
    if not (_settings["cookie"] or _settings["bearer"]):
        return {"error": "No authentication configured."}

    if path_or_url.startswith("http"):
        if not path_or_url.startswith(base):
            return {"error": "Only Bluvo internal URLs are allowed."}
        url = path_or_url
    else:
        url = base + (path_or_url if path_or_url.startswith("/") else "/" + path_or_url)

    async with httpx.AsyncClient(headers=_headers(), follow_redirects=True, timeout=15.0) as client:
        try:
            resp = await client.get(url)
        except Exception as e:
            return {"error": str(e)}

    if resp.status_code in (401, 403):
        return {"error": "Authentication failed. Check credentials in Settings."}
    if resp.status_code != 200:
        return {"error": f"Page returned HTTP {resp.status_code}."}

    soup = BeautifulSoup(resp.text, "html.parser")
    for tag in soup(["script", "style", "meta", "link"]):
        tag.decompose()

    raw = soup.get_text(separator="\n")
    text = "\n".join(ln.strip() for ln in raw.splitlines() if ln.strip())[:8000]
    tables = _from_html_any(soup)

    return {
        "url": url,
        "title": soup.title.string.strip() if soup.title else path_or_url,
        "text": text,
        "tables": tables[:5],
    }


def _from_html(soup: BeautifulSoup) -> list[dict]:
    records = []
    for table in soup.find_all("table"):
        thead = table.find("thead")
        if thead:
            headers = [th.get_text(" ", strip=True) for th in thead.find_all(["th", "td"])]
        else:
            first = table.find("tr")
            if not first:
                continue
            headers = [td.get_text(" ", strip=True) for td in first.find_all(["th", "td"])]

        if not headers or not any(_FASTAG_RE.search(h) for h in headers):
            continue

        tbody = table.find("tbody")
        rows = tbody.find_all("tr") if tbody else table.find_all("tr")[1:]
        for row in rows:
            cells = row.find_all("td")
            if not cells:
                continue
            rec = {}
            for i, cell in enumerate(cells):
                if i < len(headers) and headers[i]:
                    rec[headers[i]] = cell.get_text(" ", strip=True).replace("\xa0", " ")
            if any(v for v in rec.values()):
                records.append(rec)
    return records


def _from_html_any(soup: BeautifulSoup) -> list[dict]:
    tables = []
    for table in soup.find_all("table"):
        thead = table.find("thead")
        if thead:
            headers = [th.get_text(" ", strip=True) for th in thead.find_all(["th", "td"])]
        else:
            first = table.find("tr")
            if not first:
                continue
            headers = [td.get_text(" ", strip=True) for td in first.find_all(["th", "td"])]
        if not headers:
            continue
        tbody = table.find("tbody")
        rows = tbody.find_all("tr") if tbody else table.find_all("tr")[1:]
        data_rows = []
        for row in rows:
            cells = row.find_all("td")
            if not cells:
                continue
            rec = {}
            for i, cell in enumerate(cells):
                if i < len(headers) and headers[i]:
                    rec[headers[i]] = cell.get_text(" ", strip=True).replace("\xa0", " ")
            if any(v for v in rec.values()):
                data_rows.append(rec)
        if data_rows:
            tables.append({"headers": headers, "rows": data_rows[:50]})
    return tables


def _from_json(data: Any) -> list[dict]:
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for key in ("data", "records", "results", "items", "rows", "list", "content"):
            sub = data.get(key)
            if isinstance(sub, list):
                return [r for r in sub if isinstance(r, dict)]
    return []
