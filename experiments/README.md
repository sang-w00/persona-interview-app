# Harness experiments

Use a disposable local database and a dedicated test server. The runner changes admin settings and may call paid provider APIs.

Synthetic Korean mock interviews with planted delivery events, pushed through the real local API under different admin settings.

```bash
# 1. recordings (edge-tts, free; needs ffmpeg) → experiments/mock-interviews/<name>/{mic.wav,labels.json}
python3 experiments/make_mock_interviews.py
# 2. run conditions against the dev API (meeting rows are inserted into the dev sqlite; chunks are uploaded in real time)
python3 experiments/run_conditions.py experiments/mock-interviews/A-clean-vs-messy \
  --conditions A,B,C,D,E --judge-model qwen-plus-character   # --reuse-meeting <id> skips the 100 s capture
```

Conditions: A rules only, no context · B + preparation context · C + omni notes (both) · D C + refine · E Qwen ASR transcription.
`results/<stamp>-<name>/results.json` holds per-condition judge output, usage, repairs, note scores against `labels.json`;
`snapshot-local.json` is the analysis snapshot after the local-worker capture.

## 2026-11-17 run (A-clean-vs-messy, 101 s, 4 answers)

- Local worker: 25/31 chunks transcribed (silence chunks skipped), acoustic on all; fillers transcribed 3/6; rule-note hits:
  pause 1/2 (0/2 before the chunk-boundary pause fix), filler 1/1, slow start 1/1 (+2 false: 1.0–1.2 s planted measured as 3.0–3.2 s),
  fast 1/1, fade 2/2 (+1 false), jitter/shimmer 4 false (TTS voice).
- Judge stand-in `qwen-plus-character` (the only chat model this key can call; qwen4-max/qwen3.8-max/omni → AccessDenied.Unpurchased):
  A completed with 5 repairs (clarity scores without evidence), 9,397+5,242 tokens, 52 s · B (context) 1 repair, 10,084+6,297, 61 s ·
  D (refine) 23,166+11,090 over 2 calls, 109 s, priorities merged 3→2 · C not run (omni 403) · E Qwen ASR 25/25 chunks, fillers 2/6, spacing artifacts.
- Validation changes made from this run: quote matching ignores spacing/punctuation and may span consecutive chunks of one answer;
  `repairJudgeOutput` logs structural fixes (forgotten/duplicate segments, scores without evidence, unsupported priority evidence).

## 2026-11-17 evening rerun (after fixes; results/20261117-185714-A-clean-vs-messy)

Fixes between the runs: runner clock (questions were placed micOffsetS = 2 s early, which produced the "slow start" false alarms),
pauses straddling chunk boundaries now counted, answers no longer split at a thinking pause when timed questions exist,
jitter/shimmer defaults 0.02/0.1 → 0.045/0.13.

| | before | after |
| --- | --- | --- |
| planted events caught | 6/7 | 7/7 |
| rule notes true / false | 8 / 6 | 8 / 2 |
| answer groups (4 questions) | 5 | 4 |

Judge (stand-in qwen-plus-character): A0 old thresholds → validation failed (quote rewritten); A → 3 priorities, 2 on planted events,
1 on a false alarm only, 14.2k tokens, 56 s; B (context) → 3/3 on planted events, 14.5k tokens, 52 s; R (B + refine) → 2/3, 2 repairs,
31.7k tokens over 2 calls, 104 s. Remaining false alarms: −24 dB final drop on an unplanted TTS ending, 8.85 syll/s on the short closing answer.

