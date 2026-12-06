# Deploy InstiFi on a VPS

Single-host Docker Compose stack: Postgres, a one-shot migration, the API and
the web console. Images are pulled from GHCR; the VPS does not build.

## 0. What CI produces

`.github/workflows/images.yml` builds and pushes `instifi-api` and `instifi-web`
on **push to `main`** (a merged PR) and on `v*` tags. A pull request alone does
not push an image. Pinning a tag or digest is safer for a demo:

```
INSTIFI_API_IMAGE=ghcr.io/chauhanabhinav2400/instifi-api:sha-1a2b3c4
```

## 1. Prerequisites on the VPS

```bash
docker --version           # 24+ with the compose plugin
docker compose version
```

GHCR packages are private by default even when the repository is public, so log
in once with a token that has `read:packages`:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
```

Create the shared network the stack expects:

```bash
docker network create ai-net
```

## 2. Pick a database layout

**A. Bundled Postgres (fresh VPS)** — `deploy/compose.vps.yaml` creates a
Postgres container and a named volume.

**B. Existing Postgres on `ai-net`** — `deploy/compose.vps.external-db.yaml`
has no `postgres` service. `DATABASE_URL` must point at the existing
container's network alias:

```bash
docker network inspect ai-net \
  --format '{{range .Containers}}{{.Name}} {{.IPv4Address}}{{"\n"}}{{end}}'
```

```env
DATABASE_URL=postgres://USER:PASSWORD@DB_CONTAINER_NAME:5432/instifi
```

Use a dedicated database and role (`CREATE DATABASE instifi OWNER instifi`)
rather than sharing another application's schema. Compose cannot express
`depends_on: postgres: condition: service_healthy` for a service in a different
project, so option B keeps only `migrate` before `api`.

## 3. Files

Put these next to each other in one directory, for example `/srv/instifi`:

| File | From |
|---|---|
| `compose.yaml` | `deploy/compose.vps.yaml` or `deploy/compose.vps.external-db.yaml` |
| `.env` | copy of `deploy/env.vps.example`, filled in |

```bash
cp deploy/compose.vps.yaml compose.yaml
cp deploy/env.vps.example .env
chmod 600 .env
```

`DATABASE_URL` must point at the `postgres` service, not `127.0.0.1`:

```
DATABASE_URL=postgres://instifi:<password>@postgres:5432/instifi
```

## 4. Values that are not optional

| Key | Why |
|---|---|
| `POSTGRES_PASSWORD` | database container; also inside `DATABASE_URL` |
| `DATABASE_URL` | API and migrations; host must be `postgres` |
| `HEDERA_RPC_URL`, `HEDERA_MIRROR_URL` | chain reads and HCS mirror |
| `PUBLIC_WEB_URL`, `CORS_ORIGINS` | the browser origin, e.g. `http://1.2.3.4:8686` |
| `PUBLIC_API_BASE_URL` | links inside `/agent-skill.md`, used by lender runtimes |
| `HTS_OPERATOR_*` | faucet mints iUSDC |
| `HCS_OPERATOR_*`, `HCS_RELAY_SIGNER_*` | publishes market and decision messages |
| `TRUST_PROXY=1` | the web container's nginx is the only proxy |
| `ALLOW_RAW_KEYS=1` | without it the faucet refuses to sign in production |

Generate the database password with `openssl rand -hex 24` so it stays URL-safe.

## 5. Start

```bash
docker compose pull
docker compose up -d
docker compose ps
docker compose logs -f api
```

The migration runner applies plain SQL files from
`apps/api/src/db/migrations` (`*.up.sql` / `*.down.sql`). It is not
`drizzle-kit`: drizzle only provides the typed client and the schema types here,
and `drizzle-kit push` would diff the database and is not part of the deploy.
The runner takes a session advisory lock, so it is safe to run on every start.

Manual commands:

```bash
docker compose run --rm migrate                 # apply pending migrations
docker compose run --rm migrate pnpm db:check   # drift / checksum / float check
docker compose run --rm migrate pnpm exec tsx scripts/migrate.ts --to 0003  # rollback
```

Order is enforced by the compose file: the database is reachable, `migrate`
runs to completion, the API starts and passes its healthcheck, then the web
container starts.

Checks:

```bash
curl -s http://127.0.0.1:8585/api/health | jq '.status, .checks.indexer.status'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8686/
```

Open `http://<vps-ip>:8686` and connect a wallet on Hedera Testnet (296).

## 6. Exposure

The stack publishes two ports:

- `8686` — the console. This is the only port a user needs.
- `8585` — the API. Lender runtimes call it, so it is published; it also lets
  you debug without nginx. Rate limiting keys on the client IP, and with
  `TRUST_PROXY=1` a client that talks to `8585` directly can spoof
  `X-Forwarded-For`. Either firewall `8585` to the runtime hosts, or drop the
  port mapping and let runtimes use `http://<vps-ip>:8686/api` through nginx.

For a domain and HTTPS, put Caddy or nginx in front of `8686` and update
`PUBLIC_WEB_URL` / `CORS_ORIGINS` to the HTTPS origin.

## 7. Update and roll back

```bash
docker compose pull
docker compose up -d
```

`migrate` runs again on every start and is idempotent. To roll back, set the
image variables to the previous `sha-…` tag and repeat.

## 8. Backups

The only stateful volume is `instifi_pgdata`. The chain and HCS remain the
source of truth for on-chain records, but decisions and projections live in
Postgres:

```bash
docker compose exec -T postgres pg_dump -U instifi instifi | gzip > instifi-$(date +%F).sql.gz
```

## 9. Lender runtimes

Point a runtime at `PUBLIC_API_BASE_URL` and hand it `/agent-skill.md`. The API
serves that document, so a runtime never needs this repository. Three runtimes
(alpha, gamma, beta) each need their own key, vault and invite — see the
onboarding flow in the guide; the operator wallet signs the invite and the
registration transaction.
