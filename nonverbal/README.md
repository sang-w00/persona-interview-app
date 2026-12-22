# On-device camera analysis

MediaPipe runs in the browser. Face, pose, and hand landmarks produce timed events that can be aligned with the microphone transcript. The interview API receives structured observations. Snapshots and overlays can remain in local browser storage.

## Standalone test harness

Run `npm run nonverbal:harness` from the repository root and visit [the local harness](http://127.0.0.1:5199). The setup script prepares the browser runtime and verifies downloaded model files. Give camera permission only in a controlled test session.

Run `npm test` for geometry and event-engine checks. The application build prepares a separate asset directory with `npm run studio:vision`.

- [Pipeline](docs/PIPELINE.md) describes frame processing and storage.
- [Rubric](docs/RUBRIC.md) lists observable events and their limitations.
- [Validation protocol](docs/VALIDATION_PROTOCOL.md) covers repeatable camera checks.
