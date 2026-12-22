# Camera pipeline

1. The studio acquires a camera track after consent. The analyzer receives the existing track when available.
2. The model loader prepares face, pose, and hand landmarks. It tries GPU execution and falls back to CPU. Each frame runs the most overdue task. Stale measurements expire.
3. Feature extraction uses landmark geometry and an optional personal baseline. The rule engine manages duration, hysteresis, brief gaps, and event merging.
4. The capture module can produce a raw frame and an overlay locally. IndexedDB holds local artifacts. Treat browser profiles as containing sensitive data.
5. The meeting integration uploads event summaries and timing metadata. The server aligns observations with the interview timeline.

Check [model loading](../src/models/landmarkers.ts), [session lifecycle](../src/session/analyzer.ts), and [rule configuration](../src/config/rubric.config.ts) when changing this pipeline.
