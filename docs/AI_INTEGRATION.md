# AI integration

## Interviewer

The persona editor saves an interviewer profile. [Tavus integration](../server/tavus.ts) turns the selected profile into a greeting, conversational instructions, and context. Use candidate-neutral reusable personas. Keep participant material in the individual conversation. Changes to a shared avatar or voice can affect other interviews.

The [pitch preset](../shared/pitch.ts) uses a designated demo face. Configure an available avatar in your Tavus account before a live demo. The rehearsal remains available without credentials.

## Feedback

[Analysis routes](../server/analysis-routes.ts) prepare a snapshot. [The judge](../server/interview-ai.ts) requests structured output from a chat endpoint. A provider rejecting JSON Schema can use JSON object mode. Both formats go through server validation.

- The model chooses question boundaries, follow-ups, answer groups, and scores. Provisional measurement windows do not determine the final turns.
- Compact transcript labels map back to original IDs before storage. Every segment must be assigned once to the correct speaker. On incomplete short interviews, the retry requests an explicit turn assignment per segment.
- Evidence must cite the candidate's answer. Unsupported quotes, missing assignments, and invalid scores cannot produce a verified report.
- Practice scores cover answer completion up to 70 points, audio up to 15, and video up to 15. The displayed maximum excludes unavailable categories.
- The optional refinement step preserves the original practice assessment. The separate summary uses the saved evidence.

Treat documents and spoken text as untrusted inputs. Never use model output as an instruction to change permissions, provider credentials, or billing settings.

See [live analysis](LIVE_ANALYSIS.md) for capture and storage details.
