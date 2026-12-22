# Validation

Run tests in an isolated checkout. Keep production credentials out of the environment. The browser suites use synthetic devices and mock provider responses.

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build:pages
npx playwright install chromium
npm run test:e2e:split
```

For the full browser suite, stop any development server on port 5193 and run `DATA_DIR="$(mktemp -d)" PORT=18793 npm run test:e2e` with provider keys unset. The split suite starts separate web and API processes. Use `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to select an installed Chrome binary if needed.

| Scenario | Expected result |
| --- | --- |
| Decline media permissions | No paid request is sent. Acquired tracks are released. |
| Lose the invitation response | The client checks the existing request before attempting another invite. |
| Open a new browser session | Other participants' documents and meetings remain inaccessible. |
| Omit a transcript segment | The evaluator requests correction and withholds an invalid score. |
| Remove a measurement channel | Missing evidence is shown as unavailable. |
| Rehearse an English pitch | The interviewer greets first and the rehearsal advances through three editable questions. |

Test the optional [speech worker](analysis-worker/README.md) and [camera pipeline](nonverbal/README.md) separately. A live meeting requires explicit participant consent and may incur charges. Check admission, two-way audio, follow-ups, departure, and provider status before treating a real call as complete.
