import os
import time
from openai import OpenAI
from dotenv import load_dotenv

load_dotenv()

_client = OpenAI(
    api_key=os.environ.get("OPENAI_API_KEY", "lm-studio"),
    base_url=os.environ.get("LLM_BASE_URL", "http://127.0.0.1:1234/v1"),
)
_MODEL = os.environ.get("LLM_MODEL", "gemma-4-e2b")

# ── ANSI colours for terminal ──────────────────────────────────────────────────
_CY  = "\033[96m"
_YL  = "\033[93m"
_GR  = "\033[92m"
_RD  = "\033[91m"
_DIM = "\033[2m"
_R   = "\033[0m"


def model_name() -> str:
    return _MODEL


def _total_chars(messages: list[dict]) -> int:
    total = 0
    for m in messages:
        c = m.get("content", "")
        total += len(c) if isinstance(c, str) else sum(
            len(item.get("text", "")) for item in c if isinstance(item, dict)
        )
    return total


def _debug_print_messages(messages: list[dict]) -> None:
    total_chars  = _total_chars(messages)
    total_tokens = total_chars // 4   # rough estimate

    print(f"\n{_CY}{'='*60}{_R}")
    print(f"{_CY}  [LLM REQUEST]  model={_MODEL}{_R}")
    print(f"  total input : {total_chars:,} chars  ≈ {total_tokens:,} tokens")
    print(f"  messages    : {len(messages)} (system + {len(messages)-1} turns)")
    print(f"{_CY}{'='*60}{_R}")

    for m in messages:
        role    = m.get("role", "?").upper()
        content = m.get("content", "")
        if isinstance(content, list):
            print(f"  [{role}] multimodal ({len(content)} parts)")
        else:
            preview = content.replace("\n", " | ")
            if len(preview) > 280:
                print(f"  [{role}] {preview[:140]} {_DIM}…[{len(content)-280} chars]…{_R} {preview[-140:]}")
            else:
                print(f"  [{role}] {preview}")
    print()


# Detect if we're talking to Modal (longer timeout for cold starts)
_IS_MODAL   = "modal.run" in os.environ.get("LLM_BASE_URL", "")
_TIMEOUT    = 120 if _IS_MODAL else 60   # Modal cold start can take ~45s


def get_response(messages: list[dict]) -> str:
    _debug_print_messages(messages)
    t0 = time.perf_counter()
    try:
        response = _client.chat.completions.create(
            model=_MODEL,
            messages=messages,
            temperature=0.2,
            max_tokens=4096,
            timeout=_TIMEOUT,
        )
        elapsed = time.perf_counter() - t0
        result  = response.choices[0].message.content or ""
        out_tok = len(result) // 4
        print(f"{_GR}  [LLM] done in {elapsed:.2f}s  ≈ {out_tok} output tokens{_R}\n")
        return result
    except Exception as e:
        elapsed = time.perf_counter() - t0
        print(f"{_RD}  [LLM] error after {elapsed:.2f}s: {e}{_R}\n")
        return ""


def stream_response(messages: list[dict]):
    _debug_print_messages(messages)
    t0          = time.perf_counter()
    first_chunk = True
    chars_out   = 0

    try:
        stream = _client.chat.completions.create(
            model=_MODEL,
            messages=messages,
            temperature=0.2,
            max_tokens=4096,
            stream=True,
            timeout=_TIMEOUT,
        )

        for chunk in stream:
            delta = chunk.choices[0].delta.content
            if delta:
                if first_chunk:
                    ttft = time.perf_counter() - t0   # time-to-first-token
                    print(f"{_YL}  [LLM] first token in {ttft:.2f}s{_R}")
                    first_chunk = False
                chars_out += len(delta)
                yield {"text": delta}

        elapsed = time.perf_counter() - t0
        tok_out = chars_out // 4
        spd     = tok_out / elapsed if elapsed > 0 else 0
        print(f"{_GR}  [LLM] stream done in {elapsed:.2f}s  "
              f"≈ {tok_out} tokens out  ({spd:.1f} tok/s){_R}\n")

    except Exception as e:
        elapsed = time.perf_counter() - t0
        print(f"{_RD}  [LLM] stream error after {elapsed:.2f}s: {e}{_R}\n")
        yield {"text": f"[LM Studio error]: {str(e)}"}
