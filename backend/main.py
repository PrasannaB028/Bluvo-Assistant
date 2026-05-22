import json
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from schemas import ChatRequest, ActionRequest, SnapshotRequest, SuggestionsRequest, PageData
from extractor import build_context
from summarizer import build_messages
from printer import print_extracted, save_temp
import actions
import cache
import llm
import suggestions as sugg


# ── Streaming <think> tag stripper ────────────────────────────────────────────
class ThinkStripper:
    """
    Strips <think>...</think> blocks from a streaming text feed.
    Handles tags that span across multiple chunks.
    """
    _OPEN  = "<think>"
    _CLOSE = "</think>"

    def __init__(self):
        self._buf      = ""
        self._in_think = False

    def feed(self, text: str) -> str:
        self._buf += text
        out = []
        while self._buf:
            if self._in_think:
                end = self._buf.find(self._CLOSE)
                if end == -1:
                    # Keep buffering — closing tag not arrived yet
                    # Release chars that can never be the start of </think>
                    safe = max(0, len(self._buf) - len(self._CLOSE))
                    self._buf = self._buf[safe:]
                    break
                self._buf      = self._buf[end + len(self._CLOSE):]
                self._in_think = False
            else:
                start = self._buf.find(self._OPEN)
                if start == -1:
                    # No opening tag — release all except possible partial match
                    safe = max(0, len(self._buf) - len(self._OPEN))
                    out.append(self._buf[:safe])
                    self._buf = self._buf[safe:]
                    break
                out.append(self._buf[:start])
                self._buf      = self._buf[start + len(self._OPEN):]
                self._in_think = True
        return "".join(out)

    def flush(self) -> str:
        if self._in_think:
            return ""
        result, self._buf = self._buf, ""
        return result

app = FastAPI(title="Bluvo Assistant", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    return {"status": "ok", "model": llm.model_name()}


@app.post("/api/chat")
async def chat(req: ChatRequest):
    context = build_context(req.page_data) if req.page_data else ""
    messages = build_messages(req.question, context, req.history, req.snapshots or [])

    def event_stream():
        stripper = ThinkStripper()
        for chunk in llm.stream_response(messages):
            raw = chunk.get("text", "")
            clean = stripper.feed(raw)
            if clean:
                yield f"data: {json.dumps({'text': clean})}\n\n"
        # Flush any remaining buffered content
        tail = stripper.flush()
        if tail:
            yield f"data: {json.dumps({'text': tail})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@app.post("/api/action")
def action_endpoint(req: ActionRequest):
    title = req.page_data.page_title if req.page_data else ""
    result = actions.detect_action(req.question, title)
    description = actions.describe_action(result)
    return {"action_data": result, "description": description}


@app.post("/api/suggestions")
def suggestions_endpoint(req: SuggestionsRequest):
    context = build_context(req.page_data) if req.page_data else ""
    chips = sugg.get_suggestions(context)
    return {"suggestions": chips}


@app.post("/api/ingest")
def ingest_endpoint(req: PageData):
    """
    Receives full extracted page data from the extension.
    - Prints a structured report to the terminal.
    - Overwrites temp/page_data.json with the latest data.
    """
    data = req.model_dump()
    temp_path = save_temp(data)
    print_extracted(data)
    return {"saved": True, "temp_file": temp_path}


@app.post("/api/snapshot")
def snapshot_endpoint(req: SnapshotRequest):
    cache.save_snapshot(req.url, req.page_data)
    return {"saved": True}


@app.get("/api/snapshots")
def snapshots_endpoint(url: str):
    return {"snapshots": cache.get_snapshots(url)}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=False)
