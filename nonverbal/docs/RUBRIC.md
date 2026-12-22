# Camera observations

The [configuration](../src/config/rubric.config.ts) defines thresholds and severity. These are the default minimum durations before an observation can be recorded.

| Event | Duration | Signal |
| --- | ---: | --- |
| Gaze away | 3 s | Sustained head orientation or gaze deviation |
| Face outside the frame | 2 s | Missing or partially visible face |
| Hand near the face | 1.5 s | Apparent overlap in the camera view |
| Head tilt | 5 s | Sustained roll |
| Lateral lean | 5 s | Relative shoulder and torso geometry |
| Slouch or close framing | 8 s | Changes in posture or distance from the camera |

Camera angle, glasses, lighting, occlusion, and mobility can change these signals. A two-dimensional overlap cannot establish physical contact. Report the observed interval and uncertainty. Do not infer attention, confidence, emotion, or honesty.
