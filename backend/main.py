import json
import traceback
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, List, Optional

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field

import bluvo
from agent import choose_next_step, plan_pages
from database import (
    cache_page,
    create_session,
    delete_session,
    get_history,
    get_session_messages,
    get_sessions,
    init_db,
    save_message,
)
from llm import format_page_context, get_model_info, stream_response


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    yield


app = FastAPI(title="Bluvo Assistant", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class ChatRequest(BaseModel):
    message: str
    session_id: Optional[str] = None
    page_data: Optional[Any] = None
    screenshot: Optional[str] = None   # base64 JPEG of final page state


class AgentStepRequest(BaseModel):
    query: str
    current_url: str = ""
    page_data: dict = Field(default_factory=dict)
    page_actions: dict = Field(default_factory=dict)
    trace: List[dict] = Field(default_factory=list)
    step_no: int = 1
    screenshot: Optional[str] = None   # base64 JPEG of current page


class PlanRequest(BaseModel):
    query: str


class FastagSearchRequest(BaseModel):
    search_type: str
    value: str


class FetchPageRequest(BaseModel):
    url: str


@app.get("/")
async def web_app():
    html_path = Path(__file__).parent / "static" / "index.html"
    if html_path.exists():
        return HTMLResponse(html_path.read_text(encoding="utf-8"))
    return HTMLResponse("<h1>Web UI not found. Place index.html in backend/static/</h1>", status_code=404)


@app.post("/api/fastag/search")
async def fastag_search(req: FastagSearchRequest):
    return await bluvo.search_fastag(req.search_type, req.value)


@app.post("/api/fetch-page")
async def api_fetch_page(req: FetchPageRequest):
    return await bluvo.fetch_page(req.url)


@app.get("/api/settings")
async def api_get_settings():
    return bluvo.get_settings()


@app.post("/api/settings")
async def api_update_settings(request: Request):
    data = await request.json()
    bluvo.update_settings(data)
    return {"ok": True}


@app.get("/api/bluvo/test")
async def api_test_connection():
    return await bluvo.test_connection()


@app.get("/api/health")
async def health():
    info = get_model_info()
    return {
        "status": "ok",
        "model": info["name"],
        "supports_vision": info["supports_vision"],
        "provider": info.get("provider"),
        "configured": info.get("configured"),
    }


@app.post("/api/debug")
async def debug(req: ChatRequest):
    ctx = format_page_context(req.page_data or {})
    return {
        "page_data_type": type(req.page_data).__name__,
        "context_chars": len(ctx),
        "context_preview": ctx[:1000],
    }


@app.post("/api/agent-step")
async def agent_step(req: AgentStepRequest):
    try:
        print(f"[agent-step] step={req.step_no} url={req.current_url} query={req.query[:120]}")
        decision = choose_next_step(
            query=req.query,
            current_url=req.current_url,
            page_data=req.page_data or {},
            page_actions=req.page_actions or {},
            trace=req.trace or [],
            step_no=req.step_no,
            screenshot_b64=req.screenshot or None,
        )
        return decision
    except Exception as exc:
        print(f"[agent-step] error: {exc}")
        traceback.print_exc()
        return {
            "kind": "finish",
            "reason": f"Agent step fallback: {type(exc).__name__}: {str(exc)[:180]}",
        }


@app.post("/api/plan")
async def plan(req: PlanRequest):
    return {"pages": plan_pages(req.query)}


@app.post("/api/chat")
async def chat(req: ChatRequest):
    page_data = req.page_data or {}

    if isinstance(page_data, list):
        url = page_data[0].get("url", "") if page_data else ""
    elif isinstance(page_data, dict):
        url = page_data.get("url", "")
    else:
        url = ""

    session_id = req.session_id or await create_session(url)
    history = await get_history(session_id)

    if isinstance(page_data, list):
        for pd in page_data:
            if isinstance(pd, dict) and pd.get("url"):
                await cache_page(pd["url"], pd)
    elif isinstance(page_data, dict) and url:
        await cache_page(url, page_data)

    async def generate():
        tokens = []
        yield f"event: session\ndata: {session_id}\n\n"
        try:
            for token in stream_response(history, page_data, req.message, req.screenshot or None):
                tokens.append(token)
                yield f"event: token\ndata: {json.dumps(token)}\n\n"
            answer = "".join(tokens)
            await save_message(session_id, "user", req.message, url)
            await save_message(session_id, "assistant", answer, url)
            yield "event: done\ndata: done\n\n"
        except Exception as exc:
            print(f"[chat] error: {exc}")
            traceback.print_exc()
            yield f"event: error\ndata: {json.dumps(str(exc))}\n\n"
            yield "event: done\ndata: done\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")


@app.post("/api/session")
async def new_session(request: Request):
    body = await request.json()
    sid = await create_session(body.get("url", ""))
    return {"session_id": sid}


@app.get("/api/sessions")
async def list_sessions():
    return {"sessions": await get_sessions()}


@app.get("/api/sessions/{session_id}")
async def get_session(session_id: str):
    return {"messages": await get_session_messages(session_id)}


@app.delete("/api/sessions/{session_id}")
async def remove_session(session_id: str):
    await delete_session(session_id)
    return {"ok": True}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=False)
