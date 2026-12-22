# Deployment

The React build can be served separately from the Node API. Static hosting alone cannot run an interview. Keep provider keys and participant records on the server.

## Split hosting

1. Install dependencies with `npm ci` on a Node.js 22.13+ host. Copy `.env.example` to `.env.local` and configure the providers described in [README](README.md#configure-a-live-interview).
2. Set `APP_FRONTEND_ORIGIN` to the frontend's exact HTTPS origin, for example `https://example.github.io`. Omit the repository path and trailing slash. Set `APP_SESSION_SECRET` to an independent random secret of at least 32 characters. Set `ADMIN_KEY`. Set `APP_ACCESS_TOKEN` to require an access password for visitors.
3. Keep `BIND_HOST=127.0.0.1` behind an HTTPS reverse proxy. Give `DATA_DIR` a private, persistent directory. Start with `npm run start:api` and verify `curl -fsS http://127.0.0.1:8793/api/health`.
4. Copy `deploy/pages.env.example` to `.env.pages.local`. Set `VITE_BASE_PATH` to the public path, including both slashes, and `VITE_API_BASE_URL` to the HTTPS API URL ending in `/api`. Everything in this file is public.
5. Run `npm run build:pages`. Publish only the contents of `dist-pages/`. Check the anonymous session and model downloads from the public origin before inviting anyone.

For a same-origin deployment, leave split settings unset, set `APP_ORIGIN` to the public origin, run `npm run studio:vision && npm run build`, then `npm start`. Use a reverse proxy for TLS and access controls.

## Operational checks

- Keep database and recording backups private. Test restoration with a disposable database.
- Wait for active interviews and analyses to finish before restarting the API.
- Keep recently deployed assets available to long-lived tabs. Media analysis modules load when an invitation starts.
- [Linux and Pages helpers](docs/LINUX_GITHUB_PAGES.md) cover the optional user services and publishing scripts. See [security guidance](SECURITY.md) before opening access.
