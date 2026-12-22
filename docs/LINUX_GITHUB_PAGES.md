# Optional Linux and GitHub Pages helpers

Start with [split hosting](../DEPLOYMENT.md). A stable HTTPS API address avoids rebuilding the frontend when a development tunnel changes.

The files under `deploy/` are systemd user unit templates. Check the working directory, executable paths, and environment file before copying them to `~/.config/systemd/user/`. The API template reads `.deploy/backend.env` and runs on loopback. Set `NODE_ENV=production` in the service environment. The optional tunnel requires cloudflared and the sync service requires Git credentials.

## Publish a static build

The publisher **replaces the contents of a dedicated deployment checkout** and pushes to its main branch. Never target a source checkout. Verify the destination URL and clean working tree first.

```bash
export PAGES_REPOSITORY=your-account/your-pages-repository
export PAGES_CHECKOUT="$HOME/deployments/your-pages-repository"
npm run build:pages
node scripts/deploy-pages.mjs "$PAGES_CHECKOUT"
```

Use a separate Pages repository with an HTTPS GitHub remote. The publisher retains hashed modules from the last five distinct builds for tabs opened before deployment.

## Temporary tunnels

The optional sync timer reads the journal for the current tunnel, checks API health, updates the public URL in `.env.pages.local`, and rebuilds when the address changes. Configure both Pages variables in the sync service. Treat temporary tunnel URLs as public. Avoid them for persistent production hosting.
