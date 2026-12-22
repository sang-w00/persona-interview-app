"""Resident analysis worker for the backend GPU box (RTX 4090 or any CUDA GPU; CPU fallback).

Serves the two things the Node API needs, with no external service:
  POST /v1/audio/transcriptions   OpenAI-compatible (multipart: file, model, language|languages[], prompt)
                                  -> {"text", "language", "duration", "words": [{word,start,end,probability}]}
                                  faster-whisper large-v3-turbo with Korean filler hints so 음/어 are kept.
  POST /v1/audio/analyze          body: audio/wav (or multipart file) -> acoustic features (see features.py)
  GET  /health, GET /v1/models

Point the Node API at it with STT_BASE_URL=http://<gpu-host>:7871/v1 and STT_API_KEY=<WORKER_API_KEY>.
Run:  WORKER_API_KEY=change-me python worker.py --port 7871     (see run.sh / README.md)
"""
from __future__ import annotations

import argparse
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Optional

import numpy as np
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

import features as F

log = logging.getLogger("analysis-worker")


@asynccontextmanager
async def lifespan(_: FastAPI):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    load_model()
    yield


app = FastAPI(title="persona-interview analysis worker", lifespan=lifespan)

MODEL_ID = os.environ.get("WHISPER_MODEL", "deepdml/faster-whisper-large-v3-turbo-ct2")
DEVICE = os.environ.get("WORKER_DEVICE", "auto")
HOTWORDS = os.environ.get("STT_HOTWORDS", "음, 어, 그, 저, 그러니까, 뭐, 약간, 이제, 음… 어… 그게, 저기")
INITIAL_PROMPT = os.environ.get("STT_INITIAL_PROMPT", "음, 어, 그러니까… 저는, 어, 데이터 분석을, 음, 약간 그, 이제 맡았었고요. 뭐, 그게, 저기…")
STATE: dict = {"model": None, "device": None, "compute": None}


def load_model():
    from faster_whisper import WhisperModel
    device = DEVICE
    if device == "auto":
        try:
            import torch
            device = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:  # noqa: BLE001
            device = "cpu"
    compute = os.environ.get("WORKER_COMPUTE", "float16" if device == "cuda" else "int8")
    t0 = time.time()
    STATE["model"] = WhisperModel(MODEL_ID, device=device, compute_type=compute)
    STATE["device"], STATE["compute"] = device, compute
    # warm up STT and VAD once so the first real chunk is fast
    list(STATE["model"].transcribe(np.zeros(16000, np.float32), language="ko", beam_size=1)[0])
    F.speech_segments(np.zeros(16000, np.float32))
    log.info("loaded %s on %s/%s in %.1fs", MODEL_ID, device, compute, time.time() - t0)


def require_key(authorization: Optional[str] = Header(default=None)):
    expected = os.environ.get("WORKER_API_KEY", "")
    if expected and authorization != f"Bearer {expected}":
        raise HTTPException(status_code=401, detail="invalid worker key")


@app.get("/health")
def health():
    return {"ok": STATE["model"] is not None, "model": MODEL_ID, "device": STATE["device"], "compute": STATE["compute"]}


@app.get("/v1/models")
def models(_: None = Depends(require_key)):
    return {"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]}


@app.post("/v1/audio/transcriptions")
async def transcriptions(file: UploadFile = File(...), model: str = Form(default=""), language: str = Form(default=""),
                         prompt: str = Form(default=""), _: None = Depends(require_key), request: Request = None):
    """OpenAI-compatible transcription. `languages[]` (gpt-transcribe style) is also accepted via the raw form."""
    if STATE["model"] is None:
        raise HTTPException(status_code=503, detail="model loading")
    data = await file.read()
    try:
        x = F.load_wav(data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"unsupported audio: {e}") from e
    lang = language or ""
    if not lang and request is not None:
        form = await request.form()
        lang = str(form.get("languages[]") or form.get("languages") or "")
    lang = (lang or "ko").split(",")[0].strip()[:5] or "ko"
    # Keep our Korean filler hint first; the caller's prompt tail (previous transcript) only adds context.
    context = (prompt or "").strip()[-200:]
    initial = f"{INITIAL_PROMPT} {context}".strip()[:600]
    t0 = time.time()
    segments, info = STATE["model"].transcribe(x, language=lang, beam_size=5, temperature=0.0, word_timestamps=True, vad_filter=True,
                                               vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 200}, condition_on_previous_text=False,
                                               initial_prompt=initial, hotwords=HOTWORDS, hallucination_silence_threshold=2.0)
    words, segs = [], []
    for s in segments:
        segs.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()})
        for w in s.words or []:
            words.append({"word": w.word.strip(), "start": round(w.start, 2), "end": round(w.end, 2), "probability": round(w.probability, 2)})
    text = " ".join(s["text"] for s in segs).strip()
    log.info("stt %.1fs audio -> %d words in %.2fs", len(x) / 16000, len(words), time.time() - t0)
    return {"text": text, "language": info.language, "duration": round(len(x) / 16000, 2), "words": words, "segments": segs,
            "model": MODEL_ID, "processing_s": round(time.time() - t0, 2)}


@app.post("/v1/audio/analyze")
async def analyze(request: Request, _: None = Depends(require_key)):
    """Acoustic features for one chunk. Accepts raw audio/wav or multipart `file`."""
    ctype = request.headers.get("content-type", "")
    if ctype.startswith("multipart/"):
        form = await request.form()
        up = form.get("file")
        data = await up.read() if up is not None else b""
    else:
        data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="empty body")
    t0 = time.time()
    try:
        result = F.analyze(data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"cannot analyze audio: {e}") from e
    result["processingS"] = round(time.time() - t0, 3)
    return JSONResponse(result)


if __name__ == "__main__":
    import uvicorn
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("WORKER_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("WORKER_PORT", "7871")))
    a = ap.parse_args()
    uvicorn.run(app, host=a.host, port=a.port, log_level="info")
