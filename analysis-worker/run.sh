#!/usr/bin/env bash
# One-shot setup + start for the analysis worker on the GPU box.
#   ./run.sh setup     create .venv, install torch (CUDA 12.4 wheels by default) + requirements, download weights
#   ./run.sh start     start on 127.0.0.1:7871 (WORKER_HOST/WORKER_PORT/WORKER_API_KEY from analysis-worker/.env if present)
#   ./run.sh check     health + a synthetic transcription/analyze round trip
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
[ -f .env ] && set -a && . ./.env && set +a
PY="${PYTHON:-python3}"
TORCH_INDEX="${TORCH_INDEX:-https://download.pytorch.org/whl/cu124}"
PORT="${WORKER_PORT:-7871}"; HOST="${WORKER_HOST:-127.0.0.1}"

case "${1:-}" in
  setup)
    "$PY" -m venv .venv
    .venv/bin/pip install --upgrade pip
    .venv/bin/pip install torch --index-url "$TORCH_INDEX"
    .venv/bin/pip install -r requirements.txt
    .venv/bin/python download_models.py
    echo "setup done. Start with: ./run.sh start" ;;
  start)
    exec .venv/bin/python worker.py --host "$HOST" --port "$PORT" ;;
  check)
    curl -sf "http://$HOST:$PORT/health" && echo
    .venv/bin/python - <<'EOF'
import io, os, urllib.request, json, numpy as np, soundfile as sf
host=os.environ.get("WORKER_HOST","127.0.0.1"); port=os.environ.get("WORKER_PORT","7871"); key=os.environ.get("WORKER_API_KEY","")
sr=16000; t=np.arange(sr*2)/sr; x=(0.2*np.sin(2*np.pi*180*t)*(np.sin(2*np.pi*4*t)>0)).astype("float32")
buf=io.BytesIO(); sf.write(buf,x,sr,format="WAV",subtype="PCM_16"); wav=buf.getvalue()
req=urllib.request.Request(f"http://{host}:{port}/v1/audio/analyze", data=wav, headers={"Content-Type":"audio/wav", **({"Authorization":f"Bearer {key}"} if key else {})})
print("analyze:", {k:v for k,v in json.load(urllib.request.urlopen(req)).items() if k in ("durationS","speechS","rate","processingS")})
EOF
    echo "ok" ;;
  *) sed -n '2,6p' "$0" ;;
esac
