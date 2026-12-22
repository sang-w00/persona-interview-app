"""Fetch the worker's model weights once (they are not in git: ~1.6 GB Whisper + 2 MB Silero).

  python download_models.py            # into the Hugging Face cache (~/.cache/huggingface/hub)
  HF_HOME=/data/hf python download_models.py

Afterwards the worker runs fully offline (set HF_HUB_OFFLINE=1).
"""
import os
import sys
import time

MODEL_ID = os.environ.get("WHISPER_MODEL", "deepdml/faster-whisper-large-v3-turbo-ct2")


def main():
    from faster_whisper.utils import download_model
    t0 = time.time()
    path = download_model(MODEL_ID)
    size = sum(os.path.getsize(os.path.join(root, f)) for root, _, files in os.walk(path) for f in files)
    print(f"whisper: {MODEL_ID} -> {path} ({size / 1e9:.2f} GB, {time.time() - t0:.0f}s)")
    from silero_vad import load_silero_vad
    load_silero_vad()
    print("silero-vad: bundled with the package, ok")
    try:
        import parselmouth  # noqa: F401
        print("parselmouth: ok")
    except Exception as e:  # noqa: BLE001
        print("parselmouth missing:", e); sys.exit(1)


if __name__ == "__main__":
    main()
