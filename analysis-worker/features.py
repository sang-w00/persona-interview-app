"""Acoustic (non-verbal) features for one short mono WAV chunk, computed without any speech-to-text.

Everything here is a measurement, not a judgement: pauses, loudness, pitch movement, an articulation-rate estimate
from syllable nuclei, filled-pause candidates (flat-pitch vowel-like stretches) and voice-quality proxies. Times are
seconds relative to the chunk start. The Node API stores the result next to the chunk and turns it into observation
notes; the final LLM only ever sees these numbers, never the audio.
"""
from __future__ import annotations

import io
import math
from dataclasses import dataclass, field
from math import gcd

import numpy as np
import soundfile as sf
from scipy.signal import find_peaks, resample_poly

TARGET_SR = 16000
FRAME_S = 0.02            # RMS frame for loudness
PAUSE_MIN_S = 0.3         # silent gap counted as a pause
LONG_PAUSE_S = 1.0
FILLER_MIN_S = 0.3        # flat-pitch voiced stretch counted as a filled-pause candidate
FILLER_MAX_S = 2.0
FILLER_MAX_ST_STD = 1.0   # semitones
CONTOUR_MIN_S = 0.4       # voiced run long enough to judge its final movement
CONTOUR_STEP_ST = 1.5     # rise/fall threshold in semitones between the last two 150 ms windows


@dataclass
class Features:
    duration_s: float
    speech_s: float
    speech_segments: list[tuple[float, float]]
    pauses: list[dict]
    longest_pause_s: float
    loudness: dict
    pitch: dict
    rate: dict
    filler_candidates: list[dict]
    voice: dict
    warnings: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "durationS": round(self.duration_s, 3), "speechS": round(self.speech_s, 3),
            "speechSegments": [{"t": round(a, 3), "end": round(b, 3)} for a, b in self.speech_segments],
            "pauses": self.pauses, "longestPauseS": round(self.longest_pause_s, 3),
            "loudness": self.loudness, "pitch": self.pitch, "rate": self.rate,
            "fillerCandidates": self.filler_candidates, "voice": self.voice, "warnings": self.warnings,
        }


def load_wav(data: bytes) -> np.ndarray:
    """Decode a WAV (any rate, mono or stereo) to float32 mono at 16 kHz."""
    x, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if sr != TARGET_SR:
        g = gcd(TARGET_SR, sr)
        x = resample_poly(x, TARGET_SR // g, sr // g).astype(np.float32)
    return np.ascontiguousarray(x, dtype=np.float32)


_VAD = None


def speech_segments(x: np.ndarray, sr: int = TARGET_SR, min_silence_ms: int = 250) -> list[tuple[float, float]]:
    """Silero VAD speech intervals in seconds (model loaded once per process)."""
    global _VAD
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    if _VAD is None:
        torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
        _VAD = load_silero_vad()
    if len(x) < sr * 0.1:
        return []
    ts = get_speech_timestamps(torch.from_numpy(x), _VAD, sampling_rate=sr, threshold=0.5, min_silence_duration_ms=min_silence_ms,
                               min_speech_duration_ms=150, speech_pad_ms=60)
    return [(t["start"] / sr, t["end"] / sr) for t in ts]


def pauses_between(segs: list[tuple[float, float]]) -> list[dict]:
    out, prev_end = [], None
    for a, b in segs:
        if prev_end is not None and a - prev_end >= PAUSE_MIN_S:
            out.append({"t": round(prev_end, 3), "dur": round(a - prev_end, 3)})
        prev_end = b
    return out


def rms_db_frames(x: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    n = max(1, int(sr * FRAME_S))
    count = len(x) // n
    if count == 0:
        return np.array([]), np.array([])
    frames = x[: count * n].reshape(count, n)
    rms = np.sqrt((frames ** 2).mean(axis=1) + 1e-12)
    return np.arange(count) * FRAME_S, 20 * np.log10(np.maximum(rms, 1e-6))


def loudness_stats(x: np.ndarray, sr: int, segs: list[tuple[float, float]]) -> dict:
    t, db = rms_db_frames(x, sr)
    if not len(db) or not segs:
        return {"meanDbfs": None, "stdDb": None, "finalDropDb": None}
    voiced = np.zeros(len(db), dtype=bool)
    for a, b in segs:
        voiced[(t >= a) & (t < b)] = True
    if not voiced.any():
        return {"meanDbfs": None, "stdDb": None, "finalDropDb": None}
    v = db[voiced]
    a, b = segs[-1]
    duration = len(x) / sr
    drop = None
    # Sentence-final loudness drop: only when the last phrase ends naturally inside the chunk (not cut by the chunk boundary),
    # comparing its last 300 ms of actually-voiced frames with the phrase mean, so VAD padding/silence cannot fake a drop.
    if b <= duration - 0.15:
        seg = db[(t >= a) & (t < b)]
        last = db[(t >= max(a, b - 0.3)) & (t < b)]
        if len(seg) >= 15 and len(last):
            floor = float(seg.mean()) - 20
            last = last[last > floor]
            if len(last) >= 5:
                drop = float(last.mean() - seg.mean())
    return {"meanDbfs": round(float(v.mean()), 2), "stdDb": round(float(v.std()), 2), "finalDropDb": round(drop, 2) if drop is not None else None}


def _semitones(f0: np.ndarray) -> np.ndarray:
    return 12 * np.log2(np.maximum(f0, 1e-3) / 27.5)


def pitch_and_fillers(x: np.ndarray, sr: int) -> tuple[dict, list[dict]]:
    """F0 statistics, final-contour movement counts and filled-pause candidates (flat-pitch voiced stretches)."""
    try:
        import parselmouth
    except Exception:  # noqa: BLE001
        return {"medianHz": None, "semitoneRangeP20P80": None, "semitoneStd": None, "finalContours": {"rise": 0, "fall": 0, "flat": 0}, "voicedS": 0.0}, []
    snd = parselmouth.Sound(x.astype(np.float64), sampling_frequency=sr)
    pitch = snd.to_pitch(time_step=0.01, pitch_floor=75, pitch_ceiling=500)
    f0 = pitch.selected_array["frequency"]
    times = pitch.xs()
    voiced = f0 > 0
    if voiced.sum() < 10:
        return {"medianHz": None, "semitoneRangeP20P80": None, "semitoneStd": None, "finalContours": {"rise": 0, "fall": 0, "flat": 0}, "voicedS": round(float(voiced.sum()) * 0.01, 2)}, []
    st = _semitones(f0)
    v = st[voiced]
    stats = {"medianHz": round(float(np.median(f0[voiced])), 1), "semitoneRangeP20P80": round(float(np.percentile(v, 80) - np.percentile(v, 20)), 2),
             "semitoneStd": round(float(v.std()), 2), "voicedS": round(float(voiced.sum()) * 0.01, 2)}
    # voiced runs (gaps up to 100 ms bridged)
    runs, start, last = [], None, None
    for i, on in enumerate(voiced):
        if on:
            if start is None:
                start = i
            last = i
        elif start is not None and i - last > 10:
            runs.append((start, last)); start = None
    if start is not None:
        runs.append((start, last))
    contours = {"rise": 0, "fall": 0, "flat": 0}
    fillers = []
    for a, b in runs:
        dur = (b - a + 1) * 0.01
        seg = st[a:b + 1]
        segv = seg[voiced[a:b + 1]]
        if dur >= CONTOUR_MIN_S and len(segv) >= 30:
            step = float(segv[-15:].mean() - segv[-30:-15].mean())
            contours["rise" if step > CONTOUR_STEP_ST else "fall" if step < -CONTOUR_STEP_ST else "flat"] += 1
        if FILLER_MIN_S <= dur <= FILLER_MAX_S and len(segv) >= 20 and float(segv.std()) < FILLER_MAX_ST_STD:
            fillers.append({"t": round(float(times[a]), 3), "dur": round(dur, 3), "semitoneStd": round(float(segv.std()), 2)})
    stats["finalContours"] = contours
    return stats, fillers


def nuclei_rate(x: np.ndarray, sr: int, segs: list[tuple[float, float]]) -> dict:
    """Articulation-rate estimate without STT: energy-envelope peaks (syllable nuclei) per second of speech."""
    speech = sum(b - a for a, b in segs)
    if speech < 0.3:
        return {"nucleiPerS": None, "nuclei": 0}
    n = int(sr * 0.01)
    count = len(x) // n
    env = np.sqrt((x[: count * n].reshape(count, n) ** 2).mean(axis=1) + 1e-12)
    env = np.convolve(env, np.ones(5) / 5, mode="same")
    mask = np.zeros(count, dtype=bool)
    t = np.arange(count) * 0.01
    for a, b in segs:
        mask[(t >= a) & (t < b)] = True
    env_m = np.where(mask, env, 0)
    peaks, _ = find_peaks(env_m, distance=10, prominence=max(float(env_m.max()) * 0.08, 1e-4))
    return {"nucleiPerS": round(len(peaks) / speech, 2), "nuclei": int(len(peaks))}


def voice_quality(x: np.ndarray, sr: int) -> dict:
    try:
        import parselmouth
        from parselmouth.praat import call
        snd = parselmouth.Sound(x.astype(np.float64), sampling_frequency=sr)
        pp = call(snd, "To PointProcess (periodic, cc)", 75, 500)
        jitter = call(pp, "Get jitter (local)", 0, 0, 0.0001, 0.02, 1.3)
        shimmer = call([snd, pp], "Get shimmer (local)", 0, 0, 0.0001, 0.02, 1.3, 1.6)
        hnr = call(snd.to_harmonicity_cc(), "Get mean", 0, 0)
        f = lambda v: None if v is None or (isinstance(v, float) and math.isnan(v)) else round(float(v), 4)  # noqa: E731
        return {"jitterLocal": f(jitter), "shimmerLocal": f(shimmer), "hnrDb": f(hnr)}
    except Exception:  # noqa: BLE001
        return {"jitterLocal": None, "shimmerLocal": None, "hnrDb": None}


def analyze(data: bytes) -> dict:
    x = load_wav(data)
    sr = TARGET_SR
    duration = len(x) / sr
    warnings: list[str] = []
    peak = float(np.abs(x).max()) if len(x) else 0.0
    if peak < 0.01:
        warnings.append("near-silent input")
    segs = speech_segments(x, sr) if duration >= 0.2 else []
    speech = sum(b - a for a, b in segs)
    pauses = pauses_between(segs)
    pitch, fillers = pitch_and_fillers(x, sr) if speech >= 0.3 else ({"medianHz": None, "semitoneRangeP20P80": None, "semitoneStd": None, "finalContours": {"rise": 0, "fall": 0, "flat": 0}, "voicedS": 0.0}, [])
    # keep only filler candidates that fall inside speech
    fillers = [f for f in fillers if any(a - 0.05 <= f["t"] <= b for a, b in segs)]
    feats = Features(duration_s=duration, speech_s=speech, speech_segments=segs, pauses=pauses,
                     longest_pause_s=max([p["dur"] for p in pauses], default=0.0),
                     loudness=loudness_stats(x, sr, segs), pitch=pitch, rate=nuclei_rate(x, sr, segs),
                     filler_candidates=fillers, voice=voice_quality(x, sr) if speech >= 0.5 else {"jitterLocal": None, "shimmerLocal": None, "hnrDb": None},
                     warnings=warnings)
    return feats.as_dict()
