# Local speech worker

This optional Python service receives short WAV chunks from the Node API. It runs faster-whisper for transcription and uses Silero VAD and Praat for speech timing, pitch, and related measurements. The worker processes audio in memory. The Node API can retain recordings separately.

## Install and run

From this directory, use Bash and Python with virtual environment support. The setup script installs PyTorch, installs the Python dependencies, and downloads Whisper weights into the Hugging Face cache.

```bash
cp .env.example .env
# Replace WORKER_API_KEY in .env with a fresh secret first.
./run.sh setup
./run.sh start
```

The default PyTorch index targets CUDA 12.4. For CPU use, set `WORKER_DEVICE=cpu` and `WORKER_COMPUTE=int8` in `.env`, then run `TORCH_INDEX=https://download.pytorch.org/whl/cpu ./run.sh setup`.

In another terminal, run `./run.sh check` from this directory. It checks health and submits synthetic audio. The Node API needs `STT_BASE_URL=http://127.0.0.1:7871/v1` and `STT_API_KEY` matching the worker key.

| Route | Purpose |
| --- | --- |
| `GET /health` | Worker availability |
| `POST /v1/audio/transcriptions` | OpenAI-compatible transcription |
| `POST /v1/audio/analyze` | Acoustic measurements independent of transcript text |

## Operations

Keep the worker on loopback or an authenticated private network. Set `HF_HOME` consistently for downloads and runtime. For offline use, populate the model cache in advance, then set `HF_HUB_OFFLINE=1`. The example service file assumes a dedicated installation under `/opt`. Adjust the user and paths before use.

Run `.venv/bin/python -m pytest -q tests` for signal checks. The optional speech test expects a locally supplied Korean WAV at `tests/fixtures/sample_ko.wav` with at least 1.5 seconds of voiced speech. Only use a recording you have permission to process.
