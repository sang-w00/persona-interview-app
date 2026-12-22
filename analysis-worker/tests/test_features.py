"""Synthetic-signal checks for features.py (no model weights needed except Silero, which ships with the package).

  cd analysis-worker && .venv/bin/python -m pytest -q tests
"""
import io
import os

import numpy as np
import pytest
import soundfile as sf

import features as F

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "sample_ko.wav")


def energy_vad(x: np.ndarray, sr: int = 16000, min_silence_ms: int = 250):
    """Deterministic stand-in for Silero on synthetic tones (Silero is trained on speech and may ignore pure tones)."""
    n = int(sr * 0.02)
    frames = x[: len(x) // n * n].reshape(-1, n)
    on = np.sqrt((frames ** 2).mean(axis=1)) > 0.01
    segs, start = [], None
    for i, v in enumerate(on):
        if v and start is None:
            start = i
        if not v and start is not None:
            segs.append((start * 0.02, i * 0.02)); start = None
    if start is not None:
        segs.append((start * 0.02, len(on) * 0.02))
    merged = []
    for a, b in segs:
        if merged and a - merged[-1][1] < min_silence_ms / 1000:
            merged[-1] = (merged[-1][0], b)
        else:
            merged.append((a, b))
    return [s for s in merged if s[1] - s[0] >= 0.15]


@pytest.fixture(autouse=True)
def synthetic_vad(monkeypatch, request):
    if "real_vad" not in request.keywords:
        monkeypatch.setattr(F, "speech_segments", energy_vad)


def wav_bytes(x: np.ndarray, sr: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, x.astype("float32"), sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def tone(f0: float, seconds: float, sr: int = 16000, amp: float = 0.3) -> np.ndarray:
    t = np.arange(int(sr * seconds)) / sr
    # a buzzy vowel-like tone (fundamental + harmonics) so VAD and pitch tracking treat it as voiced
    return amp * sum(np.sin(2 * np.pi * f0 * k * t) / k for k in (1, 2, 3, 4))


def test_load_wav_resamples_24k_to_16k():
    x = F.load_wav(wav_bytes(tone(200, 1.0, sr=24000), 24000))
    assert abs(len(x) - 16000) <= 16


def test_pauses_and_speech_segments_on_a_two_burst_signal():
    sr = 16000
    x = np.concatenate([tone(180, 1.0), np.zeros(int(sr * 1.2)), tone(180, 1.0), np.zeros(int(sr * 0.3))])
    out = F.analyze(wav_bytes(x, sr))
    assert 1.6 <= out["speechS"] <= 2.4
    assert len(out["pauses"]) == 1 and 1.0 <= out["pauses"][0]["dur"] <= 1.4
    assert out["longestPauseS"] == out["pauses"][0]["dur"]


def test_flat_pitch_stretch_is_a_filler_candidate_and_pitch_stats_exist():
    out = F.analyze(wav_bytes(tone(150, 0.8), 16000))
    assert out["pitch"]["medianHz"] is not None and 120 <= out["pitch"]["medianHz"] <= 180
    assert out["pitch"]["semitoneRangeP20P80"] is not None and out["pitch"]["semitoneRangeP20P80"] < 1.0
    assert any(0.3 <= c["dur"] <= 2.0 for c in out["fillerCandidates"])


def test_silence_is_reported_not_invented():
    out = F.analyze(wav_bytes(np.zeros(16000 * 2), 16000))
    assert out["speechS"] == 0 and out["pauses"] == [] and out["fillerCandidates"] == []
    assert out["pitch"]["medianHz"] is None and "near-silent input" in out["warnings"]


@pytest.mark.real_vad
@pytest.mark.skipif(not os.path.isfile(FIXTURE), reason="Optional local speech fixture unavailable")
def test_real_korean_speech_fixture_through_silero_and_pitch():
    out = F.analyze(open(FIXTURE, "rb").read())
    assert out["speechS"] >= 1.5 and out["pitch"]["medianHz"] is not None
    assert out["rate"]["nucleiPerS"] is not None and 2.0 <= out["rate"]["nucleiPerS"] <= 8.0
    assert out["voice"]["jitterLocal"] is not None


def test_nuclei_rate_counts_amplitude_modulated_syllables():
    sr = 16000
    t = np.arange(sr * 2) / sr
    x = tone(170, 2.0) * (0.5 + 0.5 * np.sign(np.sin(2 * np.pi * 5 * t)))  # 5 bursts per second
    out = F.analyze(wav_bytes(x, sr))
    assert out["rate"]["nucleiPerS"] is not None and 3.5 <= out["rate"]["nucleiPerS"] <= 7.0
