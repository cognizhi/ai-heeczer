import { getDashboardSession, canAdmin, canOperate } from "./session";

export interface LatestScoreDetail {
  scoring_version: string;
  scoring_profile_id: string;
  final_minutes: string;
  final_fec: string;
  confidence: string;
  confidence_band: string;
  created_at: string;
  result_json: Record<string, unknown>;
}

export interface IngestEventItem {
  event_id: string;
  workspace_id: string;
  spec_version: string;
  framework_source: string;
  correlation_id: string | null;
  received_at: string;
  payload: Record<string, unknown>;
  latest_score: LatestScoreDetail | null;
}

export interface IngestLeaderboardRow {
  key: string;
  label: string;
  tasks: number;
  total_minutes: string;
  total_fec: string;
}

export interface DashboardSummaryResponse {
  ok: boolean;
  envelope_version: string;
  workspace_id: string;
  summary: {
    total_tasks: number;
    total_minutes: string;
    total_fec: string;
    confidence: Record<string, number>;
    latest_event_received_at: string | null;
  };
  trends: Array<{
    day: string;
    tasks: number;
    total_minutes: string;
    total_fec: string;
  }>;
  leaderboards: {
    users: IngestLeaderboardRow[];
    teams: IngestLeaderboardRow[];
    projects: IngestLeaderboardRow[];
    categories: IngestLeaderboardRow[];
    frameworks: IngestLeaderboardRow[];
  };
  recent_events: IngestEventItem[];
}

export interface ListEventsResponse {
  ok: boolean;
  envelope_version: string;
  workspace_id: string;
  events: IngestEventItem[];
  next_cursor: string | null;
}

export interface QueueHealthResponse {
  ok: boolean;
  envelope_version: string;
  workspace_id: string;
  worker_mode: string;
  queue_backend: string;
  status: string;
  reason: string;
  job_counts: {
    pending: number;
    running: number;
    failed: number;
    dead_letter: number;
    retries: number;
  };
  processed_event_count: number;
  latest_event_received_at: string | null;
  latest_score_created_at: string | null;
}

export interface AdminStateResponse {
  ok: boolean;
  envelope_version: string;
  workspace: {
    workspace_id: string;
    display_name: string;
    settings: Record<string, unknown>;
  };
  scoring: {
    scoring_profile_id: string;
    scoring_profile_version: string;
    tier_set_id: string;
    tier_set_version: string;
    currency: string;
    feature_test_orchestration: boolean;
  };
  audit: Array<{
    audit_id: string;
    actor: string;
    action: string;
    target_table: string | null;
    target_id: string | null;
    payload: Record<string, unknown>;
    created_at: string;
  }>;
}

export interface IngestProxyOptions {
  admin?: boolean;
  tester?: boolean;
}

export function getWorkspaceId(): string {
  return (
    process.env["HEECZER_DASHBOARD_WORKSPACE_ID"] ??
    process.env["NEXT_PUBLIC_HEECZER_WORKSPACE_ID"] ??
    "ws_test"
  );
}

export function getIngestBaseUrl(): string {
  return (
    process.env["HEECZER_INGEST_URL"] ??
    process.env["NEXT_PUBLIC_INGEST_URL"] ??
    "http://localhost:8080"
  ).replace(/\/$/, "");
}

function buildHeaders(
  init?: RequestInit,
  options?: IngestProxyOptions,
): Headers {
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type") && init?.body) {
    headers.set("content-type", "application/json");
  }
  const apiKey = process.env["HEECZER_API_KEY"];
  if (apiKey) headers.set("x-heeczer-api-key", apiKey);
  if (options?.admin) headers.set("x-heeczer-admin", "1");
  if (options?.tester) headers.set("x-heeczer-tester", "1");
  return headers;
}

export async function ingestFetch<T>(
  path: string,
  init?: RequestInit,
  options?: IngestProxyOptions,
): Promise<T> {
  const response = await fetch(`${getIngestBaseUrl()}${path}`, {
    ...init,
    headers: buildHeaders(init, options),
    cache: "no-store",
  });
  const body = (await response.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(body.error?.message ?? response.statusText);
  }
  return body as T;
}

export async function proxyIngestResponse(
  path: string,
  init?: RequestInit,
  options?: IngestProxyOptions,
): Promise<Response> {
  const response = await fetch(`${getIngestBaseUrl()}${path}`, {
    ...init,
    headers: buildHeaders(init, options),
    cache: "no-store",
  });
  const body = await response.text();
  return new Response(body, {
    status: response.status,
    headers: {
      "content-type":
        response.headers.get("content-type") ?? "application/json",
    },
  });
}

export async function requireAdminProxy(): Promise<Response | null> {
  const session = await getDashboardSession();
  if (canAdmin(session.role)) return null;
  return Response.json(
    {
      ok: false,
      error: { kind: "forbidden", message: "Admin or owner role required" },
    },
    { status: 403 },
  );
}

export async function requireOperatorProxy(): Promise<Response | null> {
  const session = await getDashboardSession();
  if (canOperate(session.role)) return null;
  return Response.json(
    {
      ok: false,
      error: {
        kind: "forbidden",
        message: "Analyst, admin, or owner role required",
      },
    },
    { status: 403 },
  );
}

export function workspaceQuery(workspaceId = getWorkspaceId()): string {
  return `workspace_id=${encodeURIComponent(workspaceId)}`;
}
