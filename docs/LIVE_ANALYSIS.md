# Live transcription and feedback

## Capture

Open `/#analysis` to inspect configuration. A configured key indicates presence, not a successful provider call. Before a live invitation the browser obtains camera and microphone access and prepares the audio worklet and vision models.

The microphone worklet sends short PCM chunks. The API can transcribe and measure the same chunk in parallel. The [local worker](../analysis-worker/README.md) provides both services. Set `AUDIO_ANALYSIS=0` when your speech provider cannot supply acoustic features.

## Timing and speaker roles

The server selects one transcript source per role. It prefers microphone text for the participant when available and uses the meeting transcript for the interviewer. It aligns timestamps to the meeting clock. Missing timestamps or a late provider transcript can leave questions unmatched. Provisional groups support measurements while the model assigns final turns.

Timed notes can describe speech rate, pauses, voice level, or visible camera events. Audio and video notes may overlap. A pause and a shift in gaze do not establish the speaker's emotional state or intent.

## API and persistence

All meeting analysis calls use the participant's session under `/api/meetings/:id/analysis`.

- The snapshot combines capture metadata, transcript segments, notes, prior reports, and current settings.
- Capture IDs and sequence numbers identify microphone chunks. Optional audio retention supports later analysis and administrator review.
- Judge requests reference the snapshot hash. A change in input or settings can make a previous assessment stale. Existing reports and bounded history support review.
- The admin panel controls transcription, acoustic thresholds, optional cloud audio notes, model settings, document context, and refinement. Cloud processing may send audio to another provider and incur charges.

Review [AI integration](AI_INTEGRATION.md) and [participant privacy](../SECURITY.md) before collecting real data.
