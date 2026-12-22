# Camera validation protocol

Use a consenting tester and a local browser profile. Record browser version, camera, lighting, model version, frame rate, and whether a personal baseline was available.

1. Start with a neutral pose and verify that the preview and model statistics update.
2. Repeat each [event](RUBRIC.md) for an interval shorter than its threshold and again for a longer interval. Compare onset, end time, and repeated detections.
3. Change lighting and camera angle. Try brief occlusions and missing landmarks. Separate missing evidence from detected behavior.
4. Stop capture during model loading and during normal inference. Verify device release, then repeat without reloading.
5. Check that the API receives only the expected observations. Remove local snapshots when the test is complete.

Use synthetic landmarks for regression tests. Keep raw frames and identifying details out of issue reports.
