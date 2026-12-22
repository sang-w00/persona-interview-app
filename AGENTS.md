# Working on Persona Interview

Read [README.md](README.md), [CONTRIBUTING.md](CONTRIBUTING.md), and the [architecture](docs/ARCHITECTURE.md). Check the current branch and working tree first. Preserve unrelated changes.

- Update shared contracts, server handlers, and clients together.
- Keep one active interviewer per invitation. Preserve request IDs, persistent locks, and recovery for uncertain provider responses. Never repeat a paid invitation automatically.
- Respect consent, device cleanup, and session ownership. Show unavailable measurements as unavailable. Never invent scores, observations, or quotes.
- Keep production data, keys, and deployment files out of Git. Use synthetic fixtures for tests and examples.
- Use isolated ports and temporary storage for local testing. Leave active production services running. Only create live provider calls when explicitly requested.
- Run the relevant [checks](VALIDATION.md) and document any untested paths in the pull request.
