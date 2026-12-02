# Deploying to Railway + Neon

First deployed on 2026-12-02 (see the status narrative in `PROJECT_CONTEXT.md`). This is the checklist for setting it up again, or in a fresh account. Rationale for the hosting choices is in `PROJECT_CONTEXT.md` §2.3-2.4; runtime behaviour is in `docs/operations.md`. Before the first deploy, prove the image locally: `pnpm docker:up && pnpm test:smoke` (see operations.md), and resolve the open decisions in `PROJECT_CONTEXT.md` §7 (regions, repo visibility).

## 1. Neon (database)

1. Create a Neon project (free tier). Region: pick the one nearest Singapore (`aws-ap-southeast-1`), and use the same region on Railway.
2. Postgres 17. Keep the default branch/database; create a role for the app if you prefer not to use the owner.
3. From **Connect**, copy two connection strings:
   - **Pooled** (host contains `-pooler`): becomes `DATABASE_URL`.
   - **Direct / unpooled** (no `-pooler`): becomes `DATABASE_URL_UNPOOLED`. Migrations take a session-level advisory lock, which a transaction-mode pooler does not preserve.
4. Append `?sslmode=verify-full` to both. (`require` also works but `pg` warns about it.)
5. Compute autosuspend: leave the default (5 min) so the database scales to zero.

## 2. Railway (one service)

Railway is configured in the **dashboard**. Config-as-code (`railway.toml`) is deprecated: services created after 2026-08-28 can't opt in, so the repo no longer ships one.

1. New project -> **Deploy from GitHub repo** -> this repository, branch `main`.
2. **Keep exactly one service.** Railway's monorepo import creates one service per package (`@worksheet-clone/web` and `@worksheet-clone/server`). This app is a single service: the image serves the SPA, `/api` and the `/collab` WebSocket from one origin, which the session cookie, the CSRF check and the WebSocket `Origin == Host` check all rely on. Delete the `web` service (Settings -> Delete Service) and keep the other one (rename it if you like).
3. **Settings -> Source**: Root Directory empty (the repo root; the Dockerfile uses it as build context).
4. **Settings -> Build**:
   - Builder: **Dockerfile**
   - Dockerfile Path: `docker/Dockerfile` (click the check mark to save). If a build says the Dockerfile isn't found, use `/docker/Dockerfile`.
   - Custom Build Command: **empty** (the Dockerfile runs `pnpm install` and `pnpm build` itself)
   - Watch Paths: empty (every push to `main` deploys)
5. **Settings -> Deploy**:
   - Custom Start Command: `node /app/server/dist/main.js`. The runtime image has node but no pnpm; Railway may pre-fill a `pnpm …` command, which fails with "The executable `pnpm` could not be found".
   - Healthcheck Path: `/api/health` (timeout 120 s if offered; migrations run before the server listens). The health check never touches the database.
   - Restart Policy: On Failure
   - **Serverless**: on (the app sleeps after ~10 minutes without outbound traffic; the first request pays a cold start and the UI shows "Waking up the server…")
6. **Settings -> Region**: the one nearest Neon.
7. **Variables** (service -> Variables; they are per service):

| Variable                | Value                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `NODE_ENV`              | `production` (the image already sets it; set it anyway)                             |
| `DATABASE_URL`          | Neon **pooled** URL with `?sslmode=verify-full`                                     |
| `DATABASE_URL_UNPOOLED` | Neon **direct** URL with `?sslmode=verify-full`                                     |
| `COOKIE_SECRET`         | `openssl rand -base64 48` (at least 32 characters). Rotating it signs everyone out. |
| `TRUST_PROXY`           | `1` (Railway puts one proxy in front). Needed so rate limits see real client IPs.   |

`PORT` is injected by Railway and read by the server; `WEB_DIST_DIR` is set by the image.

8. **Settings -> Networking**: generate a public domain. Don't add other services that talk to this one over the private network (it would keep it awake).
9. **Usage limit**: Workspace settings -> Usage -> set a hard limit and an alert. The Hobby plan is a $5/month floor that includes $5 of usage; it is not a ceiling.
10. The build log should show the Dockerfile stages (`FROM node:24-alpine`, `pnpm install --frozen-lockfile`, `pnpm build`). If it mentions Railpack or Nixpacks, the builder setting didn't stick.

## 3. First-deploy checklist

Run in order; stop at the first failure.

- [ ] Deploy logs show `applied database migrations`, then `Server listening`. A config error prints `Invalid configuration:` with every problem and exits 1.
- [ ] `curl -i https://<domain>/api/health` is `200 {"status":"ok"}` and carries `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options: DENY`.
- [ ] Sign up a real account in the browser; reload; you are still signed in (the cookie is `Secure`, so this only works over https).
- [ ] Create a workbook and open it. The header says "All changes saved" (the WebSocket connected).
- [ ] **WebSocket Origin == Host.** `/collab` upgrades are refused with 403 unless the `Origin` host equals the `Host` header. Check in the browser's Network tab (filter WS) that the `/collab` request is `101 Switching Protocols`. If it is 403, Railway is not forwarding the public `Host` unchanged: compare the `host` value in the request log line with the public domain. Fixes, in order: remove any custom proxy/CDN in front that rewrites Host; if Railway rewrites it, the check in `apps/server/src/http/same-origin.ts` needs to read `X-Forwarded-Host` when `TRUST_PROXY` is set (a code change plus a test, not a config switch).
- [ ] Browser console: no `Content Security Policy` violations. Chromium was verified locally; Firefox and Safari were not. If one blocks the socket, add `wss://<your domain>` to `connect-src` in `apps/server/src/http/security-headers.ts`.
- [ ] Open the workbook in a second browser as a second user (add them as editor): edits sync live.
- [ ] Rate limits see real IPs: in the logs, `req.remoteAddress` of your requests is your public IP, not an internal `100.64.x.x` / `10.x` address. If every request shows the same internal address, `TRUST_PROXY` is not applied (or the hop count is wrong).
- [ ] Wait ~15 minutes idle: the service shows as sleeping, Neon shows the compute suspended. Open the site: it wakes and works.
- [ ] Run the local smoke test against the public URL once: `SMOKE_BASE_URL=https://<domain> pnpm test:smoke` (it creates two throwaway users; signup is limited to 5 per hour per IP).

## Keeping costs low

The container only sleeps when nothing keeps it busy, and an open collaboration WebSocket (which the server pings) is exactly that. So the web client hangs up when the user is away (`apps/web/src/crdt/idle.ts`): after the tab has been hidden for 5 minutes, or after 30 minutes without input in a visible tab. The header then says "Paused while you're away"; coming back (tab visible, any input, or the browser going online) reconnects and syncs anything typed meanwhile. Unconfirmed changes delay the hang-up until the server confirms them (at most 2 more minutes). The last client leaving makes the server store and unload the document, after which nothing is sent to anyone.

- Set a Railway **usage limit** (hard limit plus an alert); the Hobby plan is a floor, not a ceiling.
- Keep **Serverless** enabled on the service.
- Do not add uptime pingers or monitors that call the app: any outbound traffic keeps it awake (and `/api/health` is deliberately DB-free).
- Keep **one service** (no private-network peers).
- To pause hard, remove the active deployment (operations.md, "Pause and resume").

## 4. Day to day

Deploys happen on push to the branch Railway tracks (set it to `main`; `main` only accepts green CI). Migrations run on start, before the server listens; keep them additive (operations.md). Pause/resume, backups and restores: operations.md.
