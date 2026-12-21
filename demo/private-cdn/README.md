# Local private CDN demo

This demo requires Grafana 13.3.2 and the local App Platform backend.
The backend lists and signs guides only for a caller-bound user with a verified `@grafana.com` email.
The mock CDN checks the path, key ID, expiry, and HMAC before it serves content or the catalogue.
The guide files are in this repository, so this demo does not protect the source files.
A verified `@grafana.com` address proves control of that address, not current employment.

The demo is opt-in through `docker-compose.private-cdn.yaml`.
The default `npm run server` does not start the mock CDN or configure private guide access.

## Start the demo

1. In the repository root, make a local signing key if `.env` does not contain one:

   ```bash
   grep -q '^PATHFINDER_DEMO_SIGNING_KEY=' .env 2>/dev/null || printf 'PATHFINDER_DEMO_SIGNING_KEY=%s\n' "$(openssl rand -hex 32)" >> .env
   ```

2. Build the frontend and the backend for an Apple silicon Docker host:

   ```bash
   npm run build
   npm run build:backend:linux-arm64
   ```

3. Start Grafana and the mock CDN:

   ```bash
   docker compose -f docker-compose.yaml -f docker-compose.private-cdn.yaml up -d --build grafana private-cdn
   ```

4. For this **isolated local demo only**, seed a simulated verified user email after Grafana creates its database.
   Grafana's default `admin@localhost` account is not eligible.
   Run this command from the repository root:

   ```bash
   bash demo/private-cdn/seed-demo-email.bash --seed
   ```

   The command stops Grafana before it edits a copy of the SQLite database.
   It updates exactly one local Admin with an expected email, checks database integrity, and restarts Grafana.
   If the row or integrity check fails, Grafana stays stopped and the original database is unchanged.
   The command removes its temporary file when it exits.
   The `grafana-data` volume keeps this fixture across restarts, so run the command once per new volume.

   This fixture does **not** verify ownership of `demo@grafana.com`.
   Never use this procedure on a real stack.

5. Sign in to `http://localhost:3000` as the local Admin.
6. Open `http://localhost:3000/plugins/grafana-pathfinder-app?page=configuration&dev=true`.
7. Enable the Pathfinder developer mode switch.
8. Open `http://localhost:3000/a/grafana-pathfinder-app/browse?view=all`.
9. Select **Observability Foundations**.

The developer mode switch permits localhost content URLs and disables other security protections.
Use it only on an isolated local Grafana instance.

## Add guides

The mock CDN builds a signed catalogue from `demo/private-cdn/guides/<id>/content.json` on every request.
Add a directory with a valid lowercase guide ID and a `content.json` with the same `id` and a nonempty `title`.
Refresh Browse to see the new guide without a plugin restart or a configuration change.
The backend reads the CDN catalogue again before it signs each guide URL.

A real CDN needs a publisher-maintained `/internal/packages/catalogue.json` with the same JSON list of `{ "id", "title" }` entries.
The publisher must update the index when it publishes or removes guides.
A content file without an index entry cannot appear in Browse.

## Check access

A user with a verified `@grafana.com` email can see and sign listed guides regardless of Grafana role.
A user with another domain or an unverified email cannot see or sign them.
The backend returns HTTP 403 for an unlisted guide.
The backend rejects callers whose authenticated namespace differs from the route namespace.
To add stack grants or role checks later, apply them to both the catalogue and signing routes.

The backend requests the catalogue through a short-lived signed URL and never sends that URL to the browser.
The optional `private_cdn_origin_url` sets the internal origin when the CDN URL is not reachable from the plugin container.
The local demo uses `http://private-cdn:8765` internally and `http://localhost:8765` in the browser.

Docker Compose publishes the mock CDN on host `127.0.0.1:8765`.
The containers use plaintext HTTP inside the local Docker network.
Do not serve private material with this mock.
Production uses HTTPS Fastly.
It refuses unsigned URLs and URLs with changed paths or expired signatures.
Signed URLs expire after 55 seconds.
Treat a signed URL as a temporary bearer secret.
Do not put the key or a signed URL in a log, a commit, or a support ticket.

Grafana passes only plugin settings to the plugin process.
Git ignores the local `.env` file.
Docker Compose gives its key to Grafana and the mock CDN.
Grafana forwards the key to the plugin through the listed `private_cdn_signing_key` setting.
Do not forward all host environment variables to the plugin.
