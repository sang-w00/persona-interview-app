![Persona Interview — an illustrated video call with adjustable interviewer settings](docs/images/persona-interview.png)

# Persona Interview

**Choose who interviews you, then practice the conversation you expect to have.** Build an AI interviewer, invite it to Zoom or Google Meet, and review the questions, your answers, and the evidence behind the feedback.

[Quick start](#quick-start) · [Configure a live interview](#configure-a-live-interview) · [Architecture](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md)

## What changes when you change the interviewer?

Imagine practicing the same project pitch twice. A supportive coach asks what you learned. A skeptical investor asks who would pay, then presses you for evidence. In the studio, you choose the role, expertise, tone, strictness, follow-up depth, and evaluation focus behind those conversations.

| Before the call | During the call | After the call |
| --- | --- | --- |
| Choose a persona and avatar. Add a résumé, job description, or pitch deck. | Invite one interviewer. Practice in Korean or English with follow-ups based on your answers. | Read a short assessment, inspect question-level evidence, and compare delivery observations with the transcript. |

The interface and coaching copy are primarily in Korean. The English pitch rehearsal includes three editable investor questions. Scores are for practice. They reflect answer completion and available audio and video evidence, and do not predict hiring outcomes.

## Quick start

Use **Node.js 22.13 or later** and npm. The first run needs internet access for the browser vision models.

```bash
git clone https://github.com/sang-w00/persona-interview-app.git
cd persona-interview-app
npm ci
cp .env.example .env.local
npm run dev
```

Open [the studio](http://127.0.0.1:5193). The Vite development server forwards API requests to the Node service on port 8793.

**Try it without a paid call.** Open [the English rehearsal](http://127.0.0.1:5193/?demo=rehearse), edit the questions, and select **Rehearse without a call**. Step through the greeting, questions, and closing. Rehearsal runs without an avatar, microphone, or provider key. The [VC preset](http://127.0.0.1:5193/?demo=vc) opens the regular studio with an investor profile.

## Configure a live interview

Set server credentials in `.env.local` and restart the development server. See [the environment template](.env.example) for optional provider settings.

| Capability | Configuration |
| --- | --- |
| Video interviewer | Set `TAVUS_API_KEY` and choose an avatar available to your account. Configure reusable PALs with `TAVUS_STUDIO_PAL_IDS` if needed. |
| Speech transcription | Set `STT_BASE_URL`, `STT_API_KEY`, and `STT_MODEL`. The example uses the optional [local speech worker](analysis-worker/README.md). |
| AI feedback | Set `JUDGE_API_KEY`, `JUDGE_BASE_URL`, and `JUDGE_MODEL` for a compatible chat endpoint. |
| Administration | Set a strong, unique `ADMIN_KEY`. Open [the local admin panel](http://127.0.0.1:5193/#admin) to manage voices, avatars, analysis settings, and saved interviews. |

1. Pick an interviewer, add context, and paste a Zoom or Google Meet link. The host may need to admit the interviewer.
2. Get agreement from everyone involved before enabling capture. Keep the studio tab open and grant microphone and camera access. An invitation can incur provider charges.
3. End the interview in the studio and confirm the interviewer has left. Run the evaluation once transcription finishes. If validation fails, retry evaluation on the saved transcript.

## Data and privacy

The browser processes camera frames locally for delivery analysis. It sends derived observations to the API. The meeting platform and Tavus handle the call separately. Microphone audio goes to the configured transcription service. Selected materials, transcripts, and measurements may be sent to AI providers. Administrators can access archived interviews and feedback.

Use synthetic examples in public issues. Keep participant data, credentials, and meeting links out of Git. Read [deployment and access controls](DEPLOYMENT.md) before exposing the API.

## Development

| Command | Purpose |
| --- | --- |
| `npm run typecheck` and `npm run lint` | Check TypeScript and code style |
| `npm test` | Run unit and API tests with provider fixtures |
| `npx playwright install chromium` | Install the test browser once |
| `npm run test:e2e:split` | Exercise separate web and API origins with synthetic devices |
| `npm run build:pages` | Build a static frontend in `dist-pages/` |

The application uses React, TypeScript, Vite, Express, SQLite, and MediaPipe. The optional Python worker runs faster-whisper and acoustic measurements.

[Source map](docs/ARCHITECTURE.md) · [AI integration](docs/AI_INTEGRATION.md) · [Camera pipeline](nonverbal/README.md) · [Validation](VALIDATION.md) · [Security](SECURITY.md)
