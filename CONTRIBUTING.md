# Contributing to Persona Interview

Start with the [local setup](README.md#quick-start). Use a feature branch and a pull request against `main`. If you do not have write access, work from a fork.

## Make a change

1. Describe the practice scenario, expected behavior, and a way to reproduce it with synthetic inputs.
2. Keep the UI, API, and shared types in sync. Add regression tests for failure and cancellation paths.
3. Run the [validation checks](VALIDATION.md). List what passed, what you skipped, and whether any test needs paid provider access.
4. Include before and after images for visual changes. Use fabricated identities and documents. Remove credentials, meeting links, transcripts, and identifying details from logs and screenshots.

Write developer documentation and comments in English. Keep Korean product strings, speech examples, and language-sensitive test data in their intended language.

## Review boundaries

- Review changes to consent, data retention, and administrator access explicitly.
- Preserve invitation idempotency and device cleanup. A connection timeout can occur after a provider has already created a paid meeting.
- Document new settings in `.env.example`. Browser settings prefixed with `VITE_` are public.
- Keep model weights and generated builds out of the source tree. Do not include production data in test fixtures.

Report sensitive issues through the [security process](SECURITY.md).
