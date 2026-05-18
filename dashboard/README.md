# ai-heeczer Dashboard

Next.js 15 (App Router) + TypeScript + Tailwind CSS dashboard for ai-heeczer. ADR-0008.

## Stack

| Layer        | Choice                         |
| ------------ | ------------------------------ |
| Framework    | Next.js 15, App Router         |
| Language     | TypeScript 5 strict            |
| Styles       | Tailwind CSS 3                 |
| Charts       | Recharts                       |
| Client state | TanStack Query                 |
| Unit tests   | Vitest + React Testing Library |
| E2E tests    | Playwright                     |

## Development

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # vitest (unit)
npm run typecheck  # tsc --noEmit
npm run build      # required before standalone Playwright
npm run test:e2e   # playwright starts the standalone server
```

Use `npm ci` instead of `npm install` in CI or validation runs so the checked-in
`package-lock.json` remains the source of truth.

## Pages

| Route                 | Description                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `/`                   | Overview — total tasks, HEE, FEC, confidence distribution                                |
| `/trends`             | Time-series with date-range filter and event drill-down links                            |
| `/leaderboards`       | Rankings by user, team, project, framework, and category                                 |
| `/events/[eventId]`   | Score detail with explainability trace                                                   |
| `/queue`              | Live queue/direct-ingest health, retry/DLQ counts, and latest processing timestamps      |
| `/admin`              | RBAC-gated workspace settings, active scoring defaults, audit rows, and calibration link |
| `/test-orchestration` | Fixture browser → pipeline runner → golden diff (ADR-0012)                               |
| `/settings`           | Local dashboard settings persistence                                                     |

## Data flow

Server Components call the ingestion service for live reads from
`/v1/dashboard/summary`, `/v1/events`, `/v1/queue/health`, and `/v1/admin/state`.
Browser-triggered actions use same-origin route handlers for test orchestration,
admin workspace updates, re-score, and queue/summary refreshes. Those route
handlers preserve ingest auth headers, feature gates, role checks, and audit
semantics; browser code should not call the ingest host or compose service name
directly.

When `HEECZER_DASHBOARD_ALLOW_FIXTURES=false`, as in the local SDK compose
stacks, fixture fallback is disabled so ingest connectivity or contract failures
surface as real dashboard errors. Raw local chat text is not read from persisted
storage; event drill-downs explain scores from the canonical event, latest
`ScoreResult`, privacy-safe chatbot hashes/counts, and persisted tool traces.

## Environment variables

| Variable                           | Default                 | Description                                                                                          |
| ---------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `HEECZER_INGEST_URL`               | `http://localhost:8080` | Server-side base URL of the ingestion service for live reads and proxy routes                        |
| `NEXT_PUBLIC_INGEST_URL`           | `http://localhost:8080` | Browser-visible legacy/CSP URL retained for compatibility; same-origin dashboard API routes are used |
| `HEECZER_DASHBOARD_WORKSPACE_ID`   | `ws_test`               | Workspace id to read from `/v1/events`, `/v1/dashboard/summary`, queue, admin, and re-score routes   |
| `HEECZER_DASHBOARD_ALLOW_FIXTURES` | `true`                  | Allows offline fixture rows when ingest is unavailable; compose sets this to `false`                 |
| `HEECZER_API_KEY`                  | _(unset)_               | Optional API key forwarded as `x-heeczer-api-key` when ingest auth is enabled                        |
| `HEECZER_DASHBOARD_ROLE`           | `viewer`                | Local/session role gate (`viewer`, `analyst`, `admin`, `owner`; legacy `tester` maps to `analyst`)   |
| `HEECZER_DASHBOARD_USER`           | `local-viewer`          | Local/session user label for audit-facing UI                                                         |
| `HEECZER_OIDC_ISSUER`              | _(unset)_               | Marks the session provider as OIDC when configured                                                   |

## Security

Security headers (HSTS, CSP, X-Frame-Options, etc.) are set in `next.config.ts` on every response. See plan 0010 and ADR-0008.

`Dockerfile` builds a production Next.js standalone image and runs it as a
non-root `nextjs` user. `Dockerfile.dev` is for local hot-reload work.

## Validation

```bash
npm ci
npm test
npm run typecheck
npm run build
npm run test:e2e
```

Current E2E coverage includes overview rendering, trend filtering, event
drill-down explainability, settings persistence, RBAC denial, admin settings
save, queue refresh, re-score, and the test-orchestration fixture flow.

## PRD references

- PRD §21: Dashboard and Admin UX
- PRD §21.3: Every financial number labeled "labor-equivalent estimate"
- PRD §21.3: Confidence badge visible on every score
- ADR-0008: Next.js App Router decision
- ADR-0012: Test orchestration view
