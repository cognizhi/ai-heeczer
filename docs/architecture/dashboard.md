# Dashboard Architecture

> Status: active dashboard slice.
> Owner: SDK Engineer (frontend) + Tech Lead.
> Last reviewed: 2026-05-18.

The ai-heeczer dashboard (plan 0010) is a Next.js 15 App Router application
that provides real-time visibility into effort-estimation scores and
workspace activity.

## Technology stack

| Layer           | Technology            | Notes                                                     |
| --------------- | --------------------- | --------------------------------------------------------- |
| Framework       | Next.js 15 App Router | React Server Components + `use client` islands            |
| Styling         | Tailwind CSS          | `tailwind.config.ts`                                      |
| Testing (unit)  | Vitest                | `vitest.config.ts`, runs in jsdom                         |
| Testing (E2E)   | Playwright            | `playwright.config.ts`, requires a running Next.js server |
| Package manager | npm                   | `package-lock.json`                                       |

## Data contract

The dashboard communicates with the ingestion service via the same
`envelope_version=1` JSON envelope style used by all language SDKs (ADR-0011).

### Reading scored events

The dashboard calls the ingestion service REST API. Next.js Server Components
remain the primary read path, keeping API keys out of the browser bundle.
Browser-triggered mutations and test-orchestration runs use narrow same-origin
Next.js route handlers as server-side proxies; these are not an independent BFF
contract and must preserve ingest auth, feature flags, RBAC checks, and audit
logging semantics.

```text
Browser (React)
  ├── Next.js Server Component (read)
  │     └── fetch("http://ingest:8080/…", { cache: "no-store" in local stack })
  │           └── heeczer-ingest
  │                 └── SQLite / PostgreSQL
  └── Next.js route handler (browser mutation/proxy)
    └── fetch("http://ingest:8080/…", { x-heeczer-tester/admin headers })
      └── heeczer-ingest
        └── SQLite / PostgreSQL
```

### Key API endpoints consumed

| Endpoint                             | Usage                                                                                                                                                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/dashboard/summary`          | Overview metrics, confidence counts, trend buckets, recent events, and PRD §21 leaderboards by user, team, project, framework, and category.                                                         |
| `GET /v1/events`                     | Recent event list with latest score `result_json` for drill-down links.                                                                                                                              |
| `GET /v1/events/{event_id}`          | Normalized stored event payload plus latest score detail for event drill-down; see [services/heeczer-ingest/openapi.yaml](../../services/heeczer-ingest/openapi.yaml) for the exact response schema. |
| `GET /v1/events/{event_id}/scores`   | Score history for an event.                                                                                                                                                                          |
| `GET /v1/queue/health`               | Queue/direct-ingest operational health and recent processing activity.                                                                                                                               |
| `GET /v1/admin/state`                | Workspace settings, scoring/tier defaults, feature flags, and recent audit rows.                                                                                                                     |
| `PATCH /v1/admin/workspace`          | Admin/owner local workspace settings update through a dashboard route handler.                                                                                                                       |
| `POST /v1/events/{event_id}/rescore` | Admin/analyst re-score workflow through a dashboard route handler.                                                                                                                                   |
| `POST /v1/test/score-pipeline`       | Test-orchestration pipeline runner through a dashboard route handler.                                                                                                                                |

Phase C dashboard pages consume these live read APIs in compose mode. Offline
fixture rows remain available only for standalone UI development and Playwright
snapshot runs; compose disables them so ingest failures surface as real errors.

### Local stack proxy and privacy boundary

In plan 0016 local SDK stacks, the chat UI and chatbot API may hold raw user and
assistant text for the active browser session. ai-heeczer persisted storage does
not store those raw bodies by default. Dashboard drill-downs rely on the
canonical event payload, latest `ScoreResult`, privacy-safe chatbot metadata
(`chatbot.user_sha256`, `chatbot.assistant_sha256`, character counts,
provider/model labels), and `chatbot.tool_trace`.

All browser-triggered actions use dashboard-owned same-origin route handlers.
The route handlers forward server-side ingest auth and tester/admin headers,
enforce local dashboard roles, and preserve audit behavior for workspace updates
and re-score actions.

### Environment variables

| Variable                           | Default                       | Description                                                                                                     |
| ---------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `HEECZER_INGEST_URL`               | `http://localhost:8080`       | Server/container URL for route handlers and Server Components.                                                  |
| `NEXT_PUBLIC_INGEST_URL`           | value of `HEECZER_INGEST_URL` | Browser-visible legacy/CSP base URL retained for compatibility; browser actions use same-origin route handlers. |
| `HEECZER_DASHBOARD_WORKSPACE_ID`   | `ws_test`                     | Workspace id used for live reads, queue/admin routes, and re-score requests.                                    |
| `HEECZER_DASHBOARD_ALLOW_FIXTURES` | `true`                        | Allows offline fixture rows when ingest is unavailable; compose sets this to `false`.                           |
| `HEECZER_API_KEY`                  | _(unset)_                     | Sent as `x-heeczer-api-key`. Never exposed to the browser.                                                      |
| `HEECZER_DASHBOARD_ROLE`           | `viewer`                      | Local/session role for RBAC-gated actions.                                                                      |
| `HEECZER_DASHBOARD_USER`           | `local-viewer`                | Local/session user label for audit-facing UI.                                                                   |
| `HEECZER_OIDC_ISSUER`              | _(unset)_                     | Enables OIDC provider labeling for pluggable session integration.                                               |

## Directory structure

```text
dashboard/
  src/
    app/          # Next.js App Router pages and layouts
    components/   # React components (both RSC and client islands)
    test/         # Shared test fixtures and helpers
  e2e/            # Playwright end-to-end tests
```

## Running locally

```bash
# Install dependencies
npm install

# Development server (hot reload)
npm run dev

# Production build
npm run build && npm start

# Unit tests
npm test

# E2E tests (requires a prior production build; starts standalone server)
npm run test:e2e
```

## Testing strategy

See [ADR-0012](../adr/0012-dashboard-test-orchestration.md) for the full
testing strategy. Summary:

- **Vitest** (jsdom): pure component logic, hooks, utilities.
- **Playwright**: full browser E2E against the built standalone app; route
  handler behavior is covered with unit tests. Live compose smoke validation is
  tracked in plan 0016 Phase D.

Current E2E coverage includes summary render, trend filter + event drill-down,
explainability trace load, settings persistence, admin settings save, queue
refresh, re-score, and the test-orchestration fixture/run-button flow. Route
unit tests cover RBAC denial and header forwarding for dashboard proxies.

Validation on 2026-05-18: `npm test`, `npm run typecheck`, `npm run build`, and
`npm run test:e2e` pass after `npm ci`; Playwright reports 15 passing tests.

## Integration with CI

The `integration` GitHub Actions workflow runs:

1. `cargo build -p heeczer-ingest` to produce the service binary.
2. `npm ci`, `npm run build`, and `npm run test:e2e` in `dashboard/`.
3. Playwright starts the standalone dashboard server defined in
   `dashboard/playwright.config.ts`.

See `.github/workflows/integration.yml`.
