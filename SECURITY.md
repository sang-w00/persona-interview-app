# Security and participant data

For a sensitive issue, use the repository's private vulnerability reporting form if enabled, or contact a maintainer privately. Include the affected commit, expected behavior, and a minimal synthetic reproduction. Never post a working credential, private meeting URL, audio recording, or participant record in a public issue.

## Before deployment

- Use a dedicated production administrator key and restrict access to the admin interface. It can expose recordings, transcripts, evaluations, and provider settings across sessions.
- Protect a public API with access controls and usage limits. CORS alone cannot prevent abuse of paid provider calls.
- Set an explicit frontend origin and an independent session secret for split hosting. Keep keys out of static builds and rotate any credential that becomes public.
- Restrict access to the database, audio directory, logs, backups, and provider dashboards. Define retention and deletion procedures before collecting participant data.
- Obtain consent for transcription, camera analysis, third-party processing, and administrator access. Use a private test meeting when checking a live integration.
