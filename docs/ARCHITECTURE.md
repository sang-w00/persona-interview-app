# Architecture

The browser owns interview preparation and media permissions. The API owns provider requests, session boundaries, and persistence.

```mermaid
flowchart LR
  Studio[React studio] --> API[Express API]
  API --> DB[(SQLite)]
  API --> Tavus[Tavus interviewer]
  Tavus --> Call[Zoom or Google Meet]
  Mic[Browser microphone] --> API
  Camera[Browser camera] --> Vision[Local MediaPipe]
  Vision -->|Timed observations| API
  API --> Speech[Transcription and acoustics]
  API --> Judge[Feedback model]
  API --> Report[Practice report]
```

## Source map

| Area | Start here | Responsibility |
| --- | --- | --- |
| Studio | [App](../src/App.tsx), [persona editor](../src/PersonaStudio.tsx) | Preparation steps, saved panels, invitations, recovery |
| Contracts | [setup](../shared/contracts.ts), [studio](../shared/studio.ts), [analysis](../shared/analysis.ts) | Validated settings, speaker roles, measurement and report types |
| Sessions | [session](../server/session.ts), [store](../server/store.ts) | Account-free browser sessions, owner-scoped records, locks |
| Calls | [routes](../server/app.ts), [Tavus client](../server/tavus.ts) | Request IDs, admission, lifecycle, transcript sync |
| Media | [devices](../src/invite-devices.ts), [analysis routes](../server/analysis-routes.ts) | One media grant, capture, aligned observations |
| Feedback | [judge](../server/interview-ai.ts), [report](../src/ReportWorkspace.tsx) | Turn grouping, evidence checks, score presentation |
| Administration | [admin routes](../server/admin-routes.ts), [archive](../server/interview-archive.ts) | Settings, activity, archived interviews |

## Invitation lifecycle

1. The participant selects one interviewer and provides consent. The browser prepares audio and video before sending the invitation.
2. The API validates the setup and owner, checks for an existing request, and persists the attempt. Treat an uncertain provider response as a recovery case.
3. The interviewer joins the external meeting. The studio tab handles microphone transcription, camera observations, and meeting status.
4. On departure, capture stops and the API synchronizes the transcript. A provider transcript may arrive later. The judge uses a snapshot of the available inputs.

The standard Node deployment uses SQLite under `DATA_DIR`. The alternate Worker entry point and D1 adapter live in `server/worker.ts` and `server/d1-store.ts`. Keep any changes to record ownership and locking consistent across adapters.
