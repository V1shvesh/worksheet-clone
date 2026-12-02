# Worksheet Clone — Project Context & Rationale

Companion to `CLAUDE.md`. This file explains **why**; `CLAUDE.md` says **what/how**.
Hand both files to the assistant at the start of every new session.

## 1. Goals

- Product: a usable multi-user spreadsheet others can sign up for and collaborate in.
- Learning: CRDT-based realtime systems, formula engines, grid virtualization, and disciplined AI-assisted development (plan → small commits → self-verifying tests).
- Constraints: personal budget, ability to "pause" the deployment with near-zero idle cost, everything in TypeScript, everything containerized.

## 2. Key decisions and trade-offs

### 2.1 CRDT: Yjs (decided)

Mature, fast binary encoding, `Y.UndoManager` gives per-user undo/redo out of the box (only undoes _your_ changes, not collaborators'), awareness protocol for presence, and ready-made server (Hocuspocus). Automerge has a friendlier JSON model and full history, but heavier payloads and DIY undo.

### 2.2 Backend framework: Fastify + Hocuspocus

| Axis                           | Fastify + Hocuspocus                                                                                  | NestJS                                                  | Express                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------- |
| Boilerplate for a solo project | Low                                                                                                   | High (modules, DI, decorators)                          | Low, but you assemble everything |
| TypeScript experience          | Very good; schema-typed routes (zod type provider)                                                    | Very good                                               | Weakest; types bolted on         |
| Realtime/Yjs story             | Hocuspocus is purpose-built: auth hook, persistence extension, debounced saves, read-only connections | Must wrap Hocuspocus or y-websocket in a gateway anyway | Same — wire it yourself          |
| Testability                    | `fastify.inject()` tests routes without a network                                                     | Good testing module, more setup                         | supertest, fine                  |
| Performance                    | Fastest of the three                                                                                  | Runs on Express or Fastify underneath                   | Slowest                          |
| Structure at scale             | You enforce it (we do: `domain/` is framework-free)                                                   | Enforced by the framework                               | You enforce it                   |
| Learning value                 | Learn the moving parts                                                                                | Learn an opinionated framework                          | Familiar already                 |

**Decision:** Fastify + Hocuspocus. The hard part of this project is realtime, and Hocuspocus solves exactly that part; NestJS's structure mainly pays off on larger teams. If structure becomes a pain, the `domain/` layer keeps a later migration cheap.

### 2.3 Database: Postgres + Drizzle, hosted on Neon

Data is relational (users → workbooks → members/roles), and Yjs state is just bytes (`bytea`). Postgres covers both.

| Axis                        | Postgres + Drizzle                                                    | Postgres + Prisma                      | SQLite                                                          |
| --------------------------- | --------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| Fit for users/workbooks/ACL | Excellent                                                             | Excellent                              | Good                                                            |
| Runtime weight / cold start | Light, no engine binary — matters when the container wakes from sleep | Heavier client; codegen step in builds | Lightest                                                        |
| Type safety                 | Schema in TS, SQL-like queries                                        | Generated client, great DX             | Via Drizzle too                                                 |
| Learning curve              | Need to think in SQL (a plus for learning)                            | Gentlest                               | Gentle                                                          |
| Cloud deployment            | Any managed Postgres                                                  | Any managed Postgres                   | Needs a persistent volume; single instance only; backups on you |
| Pause / idle cost           | With Neon: compute scales to zero, you pay only storage               | Same                                   | Volume billed continuously                                      |

**Decision:** Postgres + Drizzle. Prisma is a fine alternative if DX matters more than cold-start weight.

**Where Postgres runs:** Neon (free tier) rather than a Railway Postgres service, because:

- Neon compute suspends after 5 min idle and wakes in a few hundred ms → idle DB cost ≈ $0 on the free tier.
- A Railway Postgres container would be billed for RAM continuously, and a long-lived DB connection between Railway services keeps the app from sleeping.
- Neon branching gives free throwaway databases for preview deploys.
- Free-tier limits (0.5 GB storage, ~100 CU-hours/month at time of writing) are ample for a personal project; re-check before launch.

Local dev and CI use a plain `postgres` Docker container (compose / Testcontainers), so tests never depend on the network.

### 2.4 Hosting: Railway (decided) and how "pause" works

- One Railway service running one Docker image: Fastify serves the built SPA, `/api/*` REST and `/collab` WebSocket. One service means no private-network traffic, which would otherwise keep services awake.
- **Serverless (app sleeping) enabled:** Railway stops the container after ~10 min with no outbound traffic and restarts it on the next request. Caveat: open DB connections prevent sleep, so the `pg` pool uses `min: 0` and a short `idleTimeoutMillis`, and Hocuspocus flushes and closes nothing long-lived once the last client disconnects.
- Cost model: Hobby plan is a **$5/month minimum that includes $5 of usage**; a sleeping hobby app should stay inside it. It is a floor, not a ceiling — set a usage limit in Railway.
- **Hard pause:** remove the active deployment (or hit the spend limit); data lives in Neon and is unaffected. **Resume:** redeploy. No data migration needed.
- Trade-off accepted: first request after sleep pays a cold start (container + Neon wake). A "waking up…" state in the UI hides it.

### 2.5 Formula engine: HyperFormula

Runs **client-side** on each user's machine, fed from the Y.Doc. The CRDT stores only inputs; every client deterministically recomputes the same results. This answers "one edit affects many dependent cells": only the edited cell syncs, dependents recompute locally — no fan-out of writes, no conflicts on derived values.

- **License note:** HyperFormula is GPLv3 or commercial. Using `licenseKey: 'gpl-v3'` means the project should be GPLv3-compatible if distributed. Fine for an open-source personal project — decide the repo license with this in mind.
- Optional later: a server-side HyperFormula instance for validation or exports.

### 2.6 Grid: AG Grid Community behind a port (see `docs/adr/0001-grid-abstraction.md`)

- Range selection, fill handle and clipboard ranges are AG Grid Enterprise features ($999/dev). Alternatives considered: AG Grid Enterprise, Glide Data Grid, RevoGrid, Handsontable.
- **Decision:** AG Grid Community, used only to paint virtualized cells/headers and capture gestures. We build selection, keyboard, fill handle, clipboard, editor and menus ourselves in grid-agnostic TypeScript, talking to the grid through one `GridView` interface.
- **Why this avoids lock-in:** the spreadsheet _behavior_ is ours, so it survives a grid swap. Swapping = one new adapter that passes the port contract test suite. ESLint stops `ag-grid-*` imports leaking outside the adapter; e2e tests use our own `data-*` attributes, not AG Grid's DOM.
- **Cost accepted:** more code in M4/M6, and overlays (selection rectangles, fill handle, floating editor) must stay aligned with the grid while scrolling. That alignment is the main risk to watch; the fallback is a new adapter (Enterprise or another grid) without touching anything above the port.

### 2.7 State management split

- **Yjs** = shared document (cells, formats, sheet list, row/col order, workbook name).
- **Redux Toolkit** = local UI state (selection, active sheet id, edit mode, formula-bar draft, dialogs, connection/sync status, errors). Selection is stored as row/col **ids** (so it survives a collaborator inserting rows) and converted to visual indices for the grid port.
- **RTK Query** = REST data (session, workbook list, members).
- Components read doc data through small hooks (`useCell(sheetId, rowId, colId)`) built on `useSyncExternalStore` over Yjs observers, so the grid re-renders only changed cells.

### 2.8 Auth

Self-built email/password with argon2id and server-side sessions in Postgres (httpOnly, Secure, SameSite=Lax cookie). Small surface, no third-party dependency, good learning. The WebSocket handshake carries the same cookie; Hocuspocus `onAuthenticate` resolves the session and the user's role on that workbook.
Alternative if this becomes a chore: Neon Auth / an OAuth provider later.

## 3. Architecture mental model

```
Browser                                         Railway container                     Neon
┌──────────────────────────────┐   REST /api   ┌──────────────────────────┐   SQL    ┌──────────┐
│ React + Redux (UI state)     │ ────────────▶ │ Fastify routes           │ ───────▶ │ users     │
│ RTK Query (workbooks, auth)  │               │  auth, workbooks, members│          │ sessions  │
│                              │               │ domain/ (ACL, services)  │          │ workbooks │
│ Y.Doc  ◀── HocuspocusProvider│ ◀═ WS /collab═▶│ Hocuspocus               │ ───────▶ │ members   │
│   │  y-indexeddb (offline)   │               │  onAuthenticate (role)   │          │ yjs_docs  │
│   ▼                          │               │  Database ext (bytea)    │          │ (bytea)   │
│ HyperFormula (computed vals) │               └──────────────────────────┘          └──────────┘
│   ▼                          │
│ SheetViewModel → GridView    │
│   (AG Grid adapter) + overlay│
└──────────────────────────────┘
```

### 3.1 Y.Doc schema (one doc per workbook)

```
doc.getMap('meta')          → { schemaVersion: number }
doc.getArray('sheetOrder')  → sheetId[]
doc.getMap('sheets')        → sheetId → Y.Map {
    name: string, hidden: boolean,
    rowOrder: Y.Array<rowId>, colOrder: Y.Array<colId>,
    cells:   Y.Map<"rowId:colId", { v?: string|number|boolean, f?: string /* id-ref formula */ }>,
    formats: Y.Map<"rowId:colId", { bg?: string, b?: true, i?: true, u?: true }>,
    colWidths / rowHeights: Y.Map<id, number>
}
```

**Why the workbook name is not in the doc (decided 2026-11-07):** the workbook list needs every name without loading every Y.Doc, so `workbooks.name` in Postgres is the single source of truth. Renames go through `PATCH /api/workbooks/:id` (owner only); keeping a second copy in `meta` would need syncing and could drift.

**Default grid ids:** the server creates the default 100×26 row/column ids when a sheet is created (`schemaVersion` 2; older docs are migrated on load). Creating ids lazily on first write would let two clients typing into the same fresh row each append their own ids, and Yjs keeps both, shifting a user's cell to another row for everyone. Cells stay sparse; growing past the default is an explicit insert (M7).

**Why stable row/col ids:** with positional keys (`A1`), a user inserting a row while another edits `A5` would make the edit land in the wrong cell after merge. With ids, structure ops (insert/delete/reorder) only touch `rowOrder`/`colOrder`, and cell edits merge cleanly.

**Why id-based formula refs:** `=A1+B2` stored as text breaks under concurrent structure changes. Formulas are stored as e.g. `=[[r:k3f,c:9az]]+[[r:p02,c:x1m]]` and translated to A1 for the formula bar and for HyperFormula. A deleted referent becomes `#REF!`, as in Excel. A reference to another sheet carries that sheet's id in its first token (`=[[s:SHEETID,r:…,c:…]]`), so renaming a sheet never rewrites formulas; the name is printed only when displaying (quoted when needed, e.g. `'Q1 data'!A1`), and HyperFormula sees the id (its sheets are named by our ids). A deleted sheet's refs show `#REF!`; an unknown sheet name typed in a formula is kept as text and shows `#REF!`.

**Yjs has no native move:** reorder = delete + insert in one transaction. Concurrent moves of the same row can duplicate the id; the client de-duplicates when reading `rowOrder` (first occurrence wins, deterministically on all clients).

### 3.2 Edit lifecycle (requirement 6)

1. User action (type in a cell, paste a range, delete a column) → one `doc.transact(..., LOCAL_ORIGIN)`.
2. Yjs applies locally (optimistic); the observer updates HyperFormula → dependent cells re-render.
3. The provider sends one update message per transaction → the action is atomic on the wire.
4. Hocuspocus applies it, broadcasts to other clients, debounces persistence to Postgres.
5. `Y.UndoManager` (trackedOrigins = LOCAL_ORIGIN, `captureTimeout: 0`) makes each transaction — each user action — exactly one undo step, as in Excel/Sheets (decided 2026-11-08). Grouping by time would merge separate quick actions (type in A1, Enter, type in A2) into one step; time-based batching belongs only to persistence (the server's 2 s store debounce), not to undo.

### 3.3 Rollback & error handling strategy

CRDT updates cannot be "rejected" after the fact without forking state, so we prevent bad writes and recover cleanly:

- **Prevent:** viewers get `connection.readOnly = true` (server drops their updates); the UI disables editing for viewers. Client-side validation before transact (formula parse errors become a cell value, not a failed write).
- **User rollback:** undo/redo via UndoManager — inverse operations, so it is collaboration-safe.
- **Server rejection** (access revoked, doc too large, schema violation detected in `onChange`): server closes the connection with a typed close code → client shows a banner, stops editing, discards the local doc and reloads the authoritative state (pending local changes are exported to a recovery copy, not silently lost).
- **Network loss:** y-indexeddb keeps edits locally; the provider reconnects with backoff; status indicator (Saved / Saving / Offline / Reconnecting). Yjs merges on reconnect.
- **Persistence failure on the server:** retry with backoff; the in-memory doc stays authoritative; alert via logs; clients are not told "saved" until the server acks (Hocuspocus `synced`/unsynced-changes state).
- **Formula engine errors:** never crash the grid; show `#ERROR!`-style values and log.

### 3.4 Concurrency (requirement 7)

Conflict resolution comes from Yjs: last-writer-wins per cell key (deterministic across clients), structural ops merge as described above. Presence (who is in which cell) via awareness in M8. **Version history** (snapshots from the stored update log, restore points) is future scope; the persistence layer stores periodic snapshots from the start so it can be added without migration pain.

### 3.5 ACL (minimal)

`workbook_members(workbook_id, user_id, role: 'owner'|'editor'|'viewer')`. Owner: delete workbook, manage members, rename. Editor: edit content, sheets. Viewer: read-only. Enforced in `domain/acl.ts`, used by both REST handlers and Hocuspocus `onAuthenticate`. Members are added by email of an existing account (no email invites in v1).

## 4. Testing strategy

| Layer                     | Tool                                                                                              | What                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shared                    | Vitest                                                                                            | formula id-ref codec, doc accessors, zod schemas — property tests for codec round-trips                                                                                                                                           |
| server functional         | Vitest + `fastify.inject` + Testcontainers Postgres                                               | routes, ACL matrix, session handling, migrations                                                                                                                                                                                  |
| server e2e                | Vitest + real server on a random port + Testcontainers + two `HocuspocusProvider` clients in Node | signup → create workbook → two users edit → convergence; viewer writes dropped; revoked access closes socket; persistence survives restart                                                                                        |
| web functional            | Vitest + Testing Library + jsdom                                                                  | components, hooks, reducers, HyperFormula adapter, undo grouping; grid interaction against the `fake` adapter                                                                                                                     |
| grid port contract        | Vitest (fake adapter) + Playwright component tests (AG Grid adapter)                              | the same suite run against every adapter: geometry, hit-testing, refresh, event mapping                                                                                                                                           |
| web hermetic e2e          | Playwright                                                                                        | real built SPA, **no real backend**: REST mocked with `page.route`, collaboration WebSocket mocked with `page.routeWebSocket` driving an in-test Yjs doc (so we can simulate a "remote user" and server errors deterministically) |
| optional full-stack smoke | Playwright against `docker compose`                                                               | a couple of happy-path flows, run in CI nightly, not per commit                                                                                                                                                                   |

Gate summary is in `CLAUDE.md`. Running every e2e suite in a pre-commit hook would make commits take minutes, so the local hook runs the fast checks and CI runs everything on every pushed commit — main only accepts green commits.

## 5. Environment notes / quirks

- Planning happened in a Claude chat; development continues locally in Claude Code on macOS (Apple Silicon).
- Prerequisites: Node 24 LTS (pin in `.nvmrc` and `engines`), pnpm via Corepack, Docker Desktop (needed for compose and Testcontainers), Git, GitHub CLI.
- Apple Silicon vs Railway: dev images are arm64, Railway runs amd64. Let Railway or CI build the production image from the Dockerfile; when building locally for deploy, pass `--platform linux/amd64`.
- `argon2` is a native module: install dependencies inside the Docker build stage. Never copy a host `node_modules` into the image (add it to `.dockerignore`).
- Railway: set a spend limit; enable Serverless on the service; health check on `/api/health` must not touch the DB (or it keeps Neon awake).
- `/collab` upgrades are accepted only when the `Origin` host equals the `Host` header (cross-site WebSocket protection with no config). Before the first deploy, confirm Railway's proxy forwards the public `Host` unchanged, or every WebSocket will get 403.
- Neon: use the **pooled** connection string in prod; regular TCP `pg` driver (not the HTTP driver) because we need transactions.
- Choose Neon and Railway regions close to each other.

## 6. Learning goals

- Understand Yjs internals well enough to debug merge behavior (state vectors, transactions, origins).
- Build a virtualized grid with a custom selection model.
- Practice plan-first, small-commit, test-first AI-assisted development; keep a failure log (`docs/failure-log.md`).

## 7. Open decisions (ask before deciding)

| Decision                        | Notes                                                                                                                                                 | Needed by                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Repo license                    | HyperFormula's free key is GPLv3, so the project should be GPLv3-compatible (GPLv3 or AGPLv3) unless a commercial HyperFormula license is bought      | M0 (`LICENSE` file), before going public at the latest    |
| GitHub repo name and visibility | Public suits GPL and a portfolio; private is fine until launch                                                                                        | M0                                                        |
| Hosting regions                 | Developer is in Delhi. Pick Neon and Railway regions close to each other and to users (Singapore is the likely nearest pair; confirm what both offer) | M0, when the Neon project and Railway service are created |
| Custom domain                   | Optional; Railway's default domain works                                                                                                              | M9                                                        |
| Grid adapter                    | AG Grid Community for now (ADR-0001); revisit only if overlay alignment or performance becomes a real problem                                         | After M4b/M6                                              |

## 8. Status narrative

- 2026-10-04: Stack decided (Yjs, Fastify + Hocuspocus, Postgres + Drizzle on Neon, Railway). Planning docs written. Next: M0 walking skeleton.
- 2026-10-04: Stayed on AG Grid Community (Enterprise too costly for a personal project); grid isolated behind a `GridView` port, recorded in ADR-0001.
- 2026-10-04: Planning docs placed in `~/projects/worksheet-clone` (no git repo or code yet). Work moves to Claude Code. Next: propose the M0 plan, then build it.
- 2026-10-04: M0 walking skeleton built and verified locally (repo, pnpm/Turborepo, packages/shared, Fastify health route, Vite/React/Redux web app, Husky hooks, CI workflow definition, Dockerfile + compose). Pushed to a public GitHub repo once with explicit permission. **Not actually deployed to Railway/Neon yet** — deployment was explicitly deprioritized in favor of local correctness; the Dockerfile's build stage has a known-unresolved failure under `injectWorkspacePackages` (see `docs/failure-log.md`) that needs revisiting before a real deploy.
- 2026-10-04: M1 Auth complete, built and verified entirely locally (no GitHub push). Drizzle schema + migrations (users, sessions) against a local docker-compose Postgres; framework-free `domain/auth.ts` (argon2id hashing, session create/get/delete); signed httpOnly session cookie + `requireUser` preHandler; REST routes `POST /api/auth/signup|login|logout`, `GET /api/auth/me` with login rate-limited (5/min); web signup/login pages + RTK Query `authApi` + a `RequireAuth` route guard. Tested at every layer: Vitest unit/functional (incl. a real-Postgres domain test), a Testcontainers-backed server e2e (signup → me over a real HTTP+cookie round trip), and a hermetic Playwright suite (mocked REST). Three real bugs found and fixed along the way, logged in `docs/failure-log.md`: an `@fastify/rate-limit` `onRoute`-hook timing bug, cross-test-file Postgres cleanup collisions, and an RTK-Query-under-jsdom `AbortController` incompatibility. Next: M2 — Workbooks + ACL.
- 2026-11-07: M2 Workbooks + ACL complete, built and verified locally (no GitHub push). Tables `workbooks`, `workbook_members` (ownership = a member row with role `owner`), `yjs_documents`, `yjs_snapshots`; framework-free `domain/acl.ts` role→permission map (exhaustively tested) plus workbook/member services; REST for workbooks and members; a global Fastify error handler so every error uses `{ error: { code, message } }`; web workbooks page (owned/shared, create, delete-with-confirm), members dialog, and a `/workbooks/:id` placeholder for M3. Decisions: non-members get 404 (ids can't be probed), the workbook name lives only in Postgres (§3.1 updated), and there's no ownership transfer or self-leave in v1. Verified with domain/functional tests, a Testcontainers e2e of the done-when scenario, hermetic Playwright, and a two-user run against the real dev stack. Fixed along the way (logged in `docs/failure-log.md`): unexpected 500s leaked raw error messages; logout left the page signed in; login after a redirect bounced back to `/login`. Not done: styling (pages are unstyled HTML); the Docker build failure from M0 is still open. Next: M3 — realtime document backbone.
- 2026-11-07: M3 realtime backbone complete, built and verified locally (no GitHub push). Hocuspocus **v4** mounted on Fastify's own HTTP server at `/collab` (via `crossws`), cookie-session auth reusing the M2 ACL (viewers read-only), same-origin check on upgrade; a Postgres persistence extension (server seeds new docs and stores the seed at once, debounced full-state upserts, snapshots at most every 10 min, deleted workbooks skipped); live access revoked on role change / removal / delete by closing the socket so the provider re-authenticates; shared typed Y.Doc accessors; web `crdt/` layer (provider lifecycle, `collab` slice, `useDocValue`, LOCAL_ORIGIN mutations that refuse writes while read-only); a scaffold workbook page with a live sheet name. Verified by functional and Testcontainers e2e tests (convergence, viewer drop, revoke, unload, restart), hermetic Playwright running the real Hocuspocus engine in-process via `routeWebSocket`, and three real browsers on the dev stack. Bugs found and fixed (logged): per-document close doesn't make the provider re-authenticate; server shutdown deadlocked on open WebSockets (`onClose` vs `preClose`); a read-only replica that writes locally diverges permanently. Still open: Docker build (M0), styling. Next: M4a.
- 2026-11-07: M4a complete, built and verified locally (no GitHub push), executed by Sonnet subagents with each commit reviewed and re-verified here. Id-ref formula codec in `packages/shared` (A1 ⇄ `[[r:…,c:…]]` tokens with `$` flags, cell/column/row ranges, strings and function names skipped, `#REF!` for deleted rows/cols; property-tested with fast-check). Decision: the server creates the default 100×26 row/col ids at sheet creation (lazy creation corrupts positions under concurrent first writes); schema v2 migrates older docs on load and stores at once. Grid port + fake adapter + a runner-agnostic contract suite (ready for the AG Grid adapter in Playwright). HyperFormula engine (one instance per workbook, sheets named by id, one batch per Yjs transaction, text forced via leading apostrophe, empty refs = 0), `SheetViewModel`, `setCellInput` writing through `crdt/mutations`. Done-when test: a collaborator's A2 edit refreshes our `=SUM(A1:A3)` cell in the fake adapter. Measured: 10k cells / 1k formulas load in ~24 ms, an edit with 300+ dependents in ~0.8 ms. Fixed in review (logged): the editor's raw input didn't round-trip text like `007`. Next: M4b.
- 2026-11-08: M4b complete, built and verified locally (no GitHub push), executed by Sonnet subagents (two in parallel, one in a worktree) with every commit reviewed and re-verified here. AG Grid Community 36 as a render-only adapter (minimal module set; cells carry `role="gridcell"` + `data-row`/`data-col`); the M4a contract suite passes against it in a real browser via a Vite-served harness page + Playwright (Playwright component testing ruled out: it needs Vite 8 and pins another Playwright — noted in ADR-0001). Selection stored as row/col ids in Redux; Excel/Sheets keyboard map with the anchor as the active cell; floating editor; `clearRange` as exactly one transaction (undo itself is M6); overlays positioned only via `getCellRect` + scroll. The grid, AG Grid and HyperFormula load lazily when a workbook opens (≈393 KB gzip chunk; main bundle ≈129 KB gzip). Done-when verified hermetically (one Yjs update per range clear) and with three real browsers: a collaborator's A2 edit updated `=SUM(A1:A3)` for the others within ~2 ms; the viewer could not edit. Found by using the real UI and fixed (logged): AG Grid's row focus ring, the active cell following the wrong corner, Alt/AltGr characters not typing, a scoped `@ag-grid-*` gap in the import ban, and local config edits being invisible until `pnpm install` (injected workspace copy). The M3 sheet-name scaffold stays above the grid until M5's tabs. Next: M5.
- 2026-11-08: M5 sheet tabs complete, built and verified locally (no GitHub push), executed by Sonnet subagents (two in parallel, one in a worktree) with every commit reviewed and re-verified here. Cross-sheet references stored by sheet id (`[[s:…]]` tokens; renames never touch formulas; deleted sheet → `#REF!`); one formula engine per workbook, re-decoding only the formulas that point into a sheet that reappears or changes shape; sheet helpers + mutations (add, rename with case-insensitive unique names, hide/unhide, delete, reorder as one transaction each; the last visible sheet can't be hidden or deleted; the server re-adds a sheet if concurrent deletes leave none); `?sheet=` in the URL (replace-only, so Back leaves the workbook); bottom tab bar (double-click rename, menu, hidden-sheets menu, pointer drag reorder; viewers can only switch); workbook header with owner-only inline rename and Share; rename toasts for other users' sheet and workbook renames, sent by the server as Hocuspocus stateless messages and attributed from the server-side session only. The M3 scaffold is gone. Done-when verified by hermetic Playwright (a simulated remote user renames a tab: tab updates live and the toast appears) and with three real browsers (cross-sheet `SUM` updated in ~5 ms for the owner and the viewer, formula text followed a rename, `#REF!` after delete, persisted across reload). Accepted gap moved to future scope: concurrent adds/renames can produce duplicate sheet names. Main bundle ≈134 KB gzip; grid chunk ≈394 KB gzip. Next: M6.
- 2026-11-08: M6 complete, built and verified locally (no GitHub push), executed by Sonnet subagents (two in parallel, one in a worktree) with every commit reviewed and re-verified here. Per-user undo/redo (`Y.UndoManager` on `sheets` + `sheetOrder`, LOCAL_ORIGIN only, one step per action) that restores the sheet and selection of the undone action; formatting toolbar (bold/italic/underline, 10-color fill; the active cell decides the toggle; Cmd/Ctrl+B/I/U); formula bar + name box sharing the cell editor's draft; clipboard via native copy/cut/paste events — text/plain TSV of displayed values for Excel/Sheets, plus an HTML payload with raw inputs and formats for in-app pastes; formulas shifted by our own `shiftFormula` (property-tested); cut moves stored id-based formulas verbatim; fill handle with linear/number-suffix series and relative formula shifts. Every paste, fill, format and clear is one transaction and one undo step. Done-when verified hermetically (collaborator's edits survive your undo; `=A1*2` filled down 10 rows gives `=A2*2`…`=A11*2` as one Yjs update) and with three real browsers (undo kept the collaborator's cells, fill reached the others, real clipboard round trip with a textarea, viewer had no fill handle and a disabled toolbar). Accepted gaps (future scope): cut doesn't redirect formulas that pointed at the moved cells; no double-click auto-fill. Main bundle ≈138 KB gzip; grid chunk ≈400 KB gzip. Next: M7.
- 2026-11-08: M7 complete (row/column insert, delete and resize), built and verified locally (no GitHub push), executed by Sonnet subagents (two in parallel, one in a worktree) with every commit reviewed and re-verified here. Insert/delete only touch the order arrays, plus removing a deleted row's cells, formats and sizes in the same transaction; caps of 10,000 rows × 500 columns; a range whose first or last row/column is deleted shrinks to the nearest survivor inside it, as in Excel (decided), in every sheet; our own context menu (+ Ctrl+Alt+= / Ctrl+Alt+-, AltGr-safe); column resize through AG Grid (stored on release) and row resize through an overlay handle, both in the doc. Selection, an open edit and undo context stay on their cells by id; when a collaborator deletes them, the selection moves to the neighbour and the edit is cancelled with a toast. Reordering was deferred to future scope and AG Grid's column drag switched off. Done-when verified by a Testcontainers e2e (insert while a collaborator offline edits below → value lands one row lower everywhere, also after server restart), deterministic hermetic Playwright (server delivery held while the page commits), and three real browsers (an open edit followed its row through a collaborator's insert; `=SUM(A1:A3)` grew to `A1:A4`, shrank back on delete, undo restored it; viewer menu disabled). Insert/delete on a 10k-cell / 1k-formula sheet ≈ 29 ms. Main bundle ≈143 KB gzip; grid chunk ≈400 KB gzip. Next: M8.
- 2026-11-09: M8 complete (resilience and presence), built and verified locally (no GitHub push), executed by Sonnet subagents (two pairs in parallel, two in worktrees) with every commit reviewed and re-verified here. Sync status in the header (All changes saved / Saving… / Offline — changes are kept on this device / Reconnecting… / Not saved — retrying); y-indexeddb keeps the doc per user and workbook (wiped on logout and on access loss; viewers never load it), so offline edits survive a closed tab; the server retries failed stores with backoff and vetoes Hocuspocus's unload until they succeed (it would otherwise drop unsaved state), telling clients `saveFailing`/`saveRecovered`; access-loss banners (downgraded, removed, deleted — the latter via a new close reason) with a CSV download of unsaved work and a replica reset so a demoted client never diverges; error boundaries (app, grid chunk retry, engine guard → `#ERROR!`); cold-start "Waking up the server…" with GET-only retries; presence avatars and coloured remote cursors, with identity enforced on the server (spoofed states dropped, email from the session). Found only in the real-browser check and fixed: stopping Postgres crashed the server (no `error` listener on the pg pool — would also happen whenever Neon scales to zero), and the store-failure log had lost its reason. Done-when verified by hermetic Playwright (offline → edits → reconnect, every kick scenario, save failure) and three real browsers with a real Postgres stop/start. Open: launching the app offline (needs a service worker) is future scope. Main bundle ≈147 KB gzip; grid chunk ≈400 KB gzip. Next: M9.
- 2026-11-09: M9 complete locally (production hardening), executed by Sonnet subagents (two in parallel, one in a worktree) with every commit reviewed and re-verified here; nothing pushed or deployed (the user chose local only). Validated env config (production refuses to start without DATABASE_URL and a 32+ char COOKIE_SECRET — previously it silently used a dev secret); migrations on start under a Postgres advisory lock; graceful SIGTERM; helmet with a strict CSP (verified with no violations); CSRF defence (Origin==Host and JSON-only for writes; SameSite=Lax); limits (64 KB REST bodies, 2 MB WS messages, 10 MB per workbook enforced before an update is applied, 32,767 chars per cell) with a client banner + CSV download on 4413; rate limits (API, signup, per-user create/share, WS upgrades) with `TRUST_PROXY` for Railway; hourly expired-session cleanup; audit 19 → 4 findings (remaining need zod 4 / react-router 7 majors). The M0 Docker failure is fixed at the root (stale `*.tsbuildinfo` copied into the image; an injected copy of packages/config made before its files were copied; esbuild crashing under QEMU, so build stages run on the build platform): 71 MB compressed image, builds for linux/amd64 in ~36 s, runs migrations, SIGTERM exits cleanly; a Playwright smoke suite passes against the container; backup/restore rehearsed. Styling pass with light/dark tokens (the AG Grid area stays light in dark mode — future scope), README with generated screenshots, docs/deploy.md and railway.toml ready. Next: the first real deploy (needs the owner's Railway/Neon accounts and an explicit go-ahead to push).
- 2026-12-02: First deploy, live at https://worksheet-cloneserver-production.up.railway.app (Railway, one service built from `docker/Dockerfile`; Neon Postgres, Singapore). Two surprises on the way (logged): Railway's monorepo import created two services (`web` + `server`) for an app that must be one origin — the `web` one is to be deleted; and config-as-code (`railway.toml`) is deprecated and ignored for new services, so Railway guessed a `pnpm` start command the runtime image can't run — all settings now live in the dashboard (docs/deploy.md) and `railway.toml` is gone. Verified on the live URL without an account: `/api/health` 200, the full security-header set (CSP, HSTS, frame-ancestors none, nosniff), a cross-origin write refused 403, the `/collab` WebSocket upgrade 101 for same-origin (Railway forwards `Host` unchanged) and 403 for a foreign origin, and the login page loads with no console errors in Chromium. Still to check with real accounts: sign-up and session persistence, live sync between two users, real client IPs in the logs (`TRUST_PROXY`), sleep and wake.
