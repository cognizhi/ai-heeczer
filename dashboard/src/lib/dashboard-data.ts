import {
  ingestFetch,
  getWorkspaceId,
  workspaceQuery,
  type AdminStateResponse,
  type DashboardSummaryResponse,
  type IngestEventItem,
  type IngestLeaderboardRow,
  type ListEventsResponse,
  type QueueHealthResponse,
} from "./ingest-client";

export type ConfidenceBand = "High" | "Medium" | "Low";

export interface TrendPoint {
  date: string;
  tasks: number;
  hours: number;
  fec: number;
}

export interface ScoreRow {
  eventId: string;
  workspaceId: string;
  task: string;
  project: string;
  category: string;
  framework: string;
  team: string;
  user: string;
  minutes: number;
  fec: number;
  confidence: ConfidenceBand;
  timestamp: string;
  correlationId: string | null;
  summary: string;
  trace: Array<{ label: string; value: string }>;
  event: Record<string, unknown>;
  scoreResult: Record<string, unknown> | null;
}

export interface LeaderboardRow {
  label: string;
  tasks: number;
  hours: number;
  fec: number;
  confidence: ConfidenceBand;
}

export interface QueueMetric {
  label: string;
  value: string;
  state: "good" | "warn" | "bad";
}

export interface QueueSnapshot {
  metrics: QueueMetric[];
  workerMode: string;
  queueBackend: string;
  status: string;
  reason: string;
  latestEventReceivedAt: string | null;
  latestScoreCreatedAt: string | null;
}

const fallbackScores: ScoreRow[] = [
  {
    eventId: "00000000-0000-4000-8000-000000000101",
    workspaceId: "ws_test",
    task: "PRD section synthesis",
    project: "platform-roi",
    category: "summarization",
    framework: "langgraph",
    team: "AI Enablement",
    user: "u-alina",
    minutes: 64,
    fec: 96,
    confidence: "High",
    timestamp: "2026-04-25T08:35:00Z",
    correlationId: "fallback:1",
    summary: "Structured source material into release-ready product language.",
    trace: [
      { label: "Base cognitive units", value: "42.00" },
      { label: "Task category multiplier", value: "summarization / 1.15" },
      { label: "Review adjustment", value: "human-in-loop present" },
      { label: "Confidence", value: "High from complete telemetry" },
    ],
    event: {},
    scoreResult: null,
  },
  {
    eventId: "00000000-0000-4000-8000-000000000102",
    workspaceId: "ws_test",
    task: "CI failure triage",
    project: "sdk-parity",
    category: "root_cause_analysis",
    framework: "google_adk",
    team: "SDK",
    user: "u-mika",
    minutes: 38,
    fec: 57,
    confidence: "Medium",
    timestamp: "2026-04-25T09:15:00Z",
    correlationId: "fallback:2",
    summary: "Clustered failed jobs and identified a contract drift candidate.",
    trace: [
      { label: "Base cognitive units", value: "31.00" },
      { label: "Risk class", value: "medium" },
      { label: "Retries", value: "1 retry penalty" },
      { label: "Confidence", value: "Medium from partial context" },
    ],
    event: {},
    scoreResult: null,
  },
  {
    eventId: "00000000-0000-4000-8000-000000000103",
    workspaceId: "ws_test",
    task: "Queue backlog report",
    project: "ingestion-service",
    category: "planning",
    framework: "cli",
    team: "Platform",
    user: "u-ren",
    minutes: 24,
    fec: 36,
    confidence: "Low",
    timestamp: "2026-04-24T16:40:00Z",
    correlationId: "fallback:3",
    summary: "Estimated queue delay impact from sparse worker telemetry.",
    trace: [
      { label: "Base cognitive units", value: "20.00" },
      { label: "Telemetry completeness", value: "missing queue age p95" },
      { label: "Confidence", value: "Low until worker metrics ship" },
    ],
    event: {},
    scoreResult: null,
  },
];

const fallbackTrends: TrendPoint[] = [
  { date: "Apr 19", tasks: 18, hours: 9.4, fec: 846 },
  { date: "Apr 20", tasks: 21, hours: 12.1, fec: 1089 },
  { date: "Apr 21", tasks: 17, hours: 8.7, fec: 783 },
  { date: "Apr 22", tasks: 34, hours: 19.8, fec: 1782 },
  { date: "Apr 23", tasks: 29, hours: 16.2, fec: 1458 },
  { date: "Apr 24", tasks: 26, hours: 14.6, fec: 1314 },
  { date: "Apr 25", tasks: 31, hours: 18.9, fec: 1701 },
];

function objectAt(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const child = value[key];
  return child && typeof child === "object" && !Array.isArray(child)
    ? (child as Record<string, unknown>)
    : {};
}

function stringAt(
  value: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  const child = value[key];
  return typeof child === "string" && child.trim() ? child : fallback;
}

function numberFromDecimal(raw: string | number | undefined | null): number {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string") return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeConfidence(raw?: string | null): ConfidenceBand {
  switch (raw) {
    case "High":
    case "Medium":
    case "Low":
      return raw;
    default:
      return "Low";
  }
}

function formatDateLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function explainabilityTrace(
  result: Record<string, unknown> | null,
): Array<{ label: string; value: string }> {
  if (!result) return [];
  const bcu = objectAt(result, "bcu_breakdown");
  const context = objectAt(result, "context_multiplier");
  const tier = objectAt(result, "tier");
  const trace: Array<{ label: string; value: string }> = [];
  if (Object.keys(bcu).length > 0) {
    trace.push({ label: "Base cognitive units", value: JSON.stringify(bcu) });
  }
  if (result["category_multiplier"] !== undefined) {
    trace.push({
      label: "Category multiplier",
      value: String(result["category_multiplier"]),
    });
  }
  if (Object.keys(context).length > 0) {
    trace.push({
      label: "Context multipliers",
      value: JSON.stringify(context),
    });
  }
  if (Object.keys(tier).length > 0) {
    trace.push({
      label: "Tier and rate",
      value:
        `${stringAt(tier, "id", "unknown")} / ${String(tier["hourly_rate"] ?? "n/a")} ${String(tier["currency"] ?? "")}`.trim(),
    });
  }
  trace.push({
    label: "Final estimate",
    value: `${String(result["final_estimated_minutes"] ?? "0")} minutes / $${String(result["financial_equivalent_cost"] ?? "0")} labor-equivalent estimate`,
  });
  trace.push({
    label: "Confidence",
    value: `${String(result["confidence_band"] ?? "Low")} (${String(result["confidence_score"] ?? "n/a")})`,
  });
  return trace;
}

function scoreRowFromEvent(event: IngestEventItem): ScoreRow {
  const payload = event.payload;
  const task = objectAt(payload, "task");
  const identity = objectAt(payload, "identity");
  const score = event.latest_score;
  const result = score?.result_json ?? null;
  const resultMinutes = result?.["final_estimated_minutes"];
  const resultFec = result?.["financial_equivalent_cost"];
  return {
    eventId: event.event_id,
    workspaceId: event.workspace_id,
    task: stringAt(task, "name", event.event_id),
    project: stringAt(payload, "project_id", "unknown"),
    category: stringAt(
      task,
      "category",
      result ? stringAt(result, "category", "uncategorized") : "uncategorized",
    ),
    framework: event.framework_source,
    team: stringAt(identity, "team_id", "unknown"),
    user: stringAt(identity, "user_id", "unknown"),
    minutes: numberFromDecimal(
      score?.final_minutes ?? (resultMinutes as string | undefined),
    ),
    fec: numberFromDecimal(
      score?.final_fec ?? (resultFec as string | undefined),
    ),
    confidence: normalizeConfidence(
      score?.confidence_band ??
        (result?.["confidence_band"] as string | undefined),
    ),
    timestamp: event.received_at,
    correlationId: event.correlation_id,
    summary: result
      ? stringAt(result, "human_summary", "Score result persisted by ingest.")
      : "Event is waiting for a score.",
    trace: explainabilityTrace(result),
    event: payload,
    scoreResult: result,
  };
}

function groupFallback(
  key: keyof Pick<
    ScoreRow,
    "team" | "project" | "framework" | "category" | "user"
  >,
): LeaderboardRow[] {
  const rows = new Map<
    string,
    { tasks: number; minutes: number; fec: number; confidence: ConfidenceBand }
  >();
  for (const score of fallbackScores) {
    const label = score[key];
    const current = rows.get(label) ?? {
      tasks: 0,
      minutes: 0,
      fec: 0,
      confidence: score.confidence,
    };
    current.tasks += 1;
    current.minutes += score.minutes;
    current.fec += score.fec;
    current.confidence =
      current.confidence === "Low" || score.confidence === "Low"
        ? "Low"
        : score.confidence === "Medium"
          ? "Medium"
          : current.confidence;
    rows.set(label, current);
  }
  return [...rows.entries()]
    .map(([label, row]) => ({
      label,
      tasks: row.tasks,
      hours: Number((row.minutes / 60).toFixed(1)),
      fec: row.fec,
      confidence: row.confidence,
    }))
    .sort((a, b) => b.fec - a.fec);
}

function fallbackQueue(): QueueSnapshot {
  return {
    metrics: [
      { label: "Pending", value: "18", state: "warn" },
      { label: "Running", value: "0", state: "good" },
      { label: "Retries", value: "3", state: "warn" },
      { label: "DLQ", value: "0", state: "good" },
      { label: "Processed", value: "3", state: "good" },
    ],
    workerMode: "offline",
    queueBackend: "fixture",
    status: "offline",
    reason:
      "Using dashboard fallback fixtures because ingest is not reachable.",
    latestEventReceivedAt: null,
    latestScoreCreatedAt: null,
  };
}

function fallbackData() {
  const totalMinutes = fallbackScores.reduce(
    (sum, score) => sum + score.minutes,
    0,
  );
  const totalFec = fallbackScores.reduce((sum, score) => sum + score.fec, 0);
  return {
    source: "fallback" as const,
    workspaceId: "ws_test",
    summary: {
      totalTasks: fallbackScores.length,
      hours: Number((totalMinutes / 60).toFixed(1)),
      days: Number((totalMinutes / 480).toFixed(2)),
      fec: totalFec,
      confidence: {
        High: fallbackScores.filter((score) => score.confidence === "High")
          .length,
        Medium: fallbackScores.filter((score) => score.confidence === "Medium")
          .length,
        Low: fallbackScores.filter((score) => score.confidence === "Low")
          .length,
      },
    },
    trends: fallbackTrends,
    scores: fallbackScores,
    leaderboards: {
      team: groupFallback("team"),
      project: groupFallback("project"),
      framework: groupFallback("framework"),
      category: groupFallback("category"),
      user: groupFallback("user"),
    },
    queue: fallbackQueue(),
  };
}

function allowFixtureFallback(): boolean {
  return process.env["HEECZER_DASHBOARD_ALLOW_FIXTURES"] !== "false";
}

function leaderboardRows(rows: IngestLeaderboardRow[]): LeaderboardRow[] {
  return rows.map((row) => ({
    label: row.label,
    tasks: row.tasks,
    hours: Number((numberFromDecimal(row.total_minutes) / 60).toFixed(1)),
    fec: numberFromDecimal(row.total_fec),
    confidence: "Medium",
  }));
}

export function queueSnapshotFromResponse(
  response: QueueHealthResponse,
): QueueSnapshot {
  const counts = response.job_counts;
  return {
    metrics: [
      {
        label: "Pending",
        value: counts.pending.toLocaleString(),
        state: counts.pending > 0 ? "warn" : "good",
      },
      {
        label: "Running",
        value: counts.running.toLocaleString(),
        state: "good",
      },
      {
        label: "Retries",
        value: counts.retries.toLocaleString(),
        state: counts.retries > 0 ? "warn" : "good",
      },
      {
        label: "DLQ",
        value: counts.dead_letter.toLocaleString(),
        state: counts.dead_letter > 0 ? "bad" : "good",
      },
      {
        label: "Processed",
        value: response.processed_event_count.toLocaleString(),
        state: "good",
      },
    ],
    workerMode: response.worker_mode,
    queueBackend: response.queue_backend,
    status: response.status,
    reason: response.reason,
    latestEventReceivedAt: response.latest_event_received_at,
    latestScoreCreatedAt: response.latest_score_created_at,
  };
}

export async function getQueueSnapshot(
  workspaceId = getWorkspaceId(),
): Promise<QueueSnapshot> {
  const response = await ingestFetch<QueueHealthResponse>(
    `/v1/queue/health?${workspaceQuery(workspaceId)}`,
  );
  return queueSnapshotFromResponse(response);
}

export async function getDashboardData() {
  try {
    const workspaceId = getWorkspaceId();
    const [summary, queue] = await Promise.all([
      ingestFetch<DashboardSummaryResponse>(
        `/v1/dashboard/summary?${workspaceQuery(workspaceId)}`,
      ),
      getQueueSnapshot(workspaceId),
    ]);
    const scores = summary.recent_events.map(scoreRowFromEvent);
    const totalMinutes = numberFromDecimal(summary.summary.total_minutes);
    const totalFec = numberFromDecimal(summary.summary.total_fec);
    return {
      source: "live" as const,
      workspaceId: summary.workspace_id,
      summary: {
        totalTasks: summary.summary.total_tasks,
        hours: Number((totalMinutes / 60).toFixed(1)),
        days: Number((totalMinutes / 480).toFixed(2)),
        fec: totalFec,
        confidence: {
          High: summary.summary.confidence["High"] ?? 0,
          Medium: summary.summary.confidence["Medium"] ?? 0,
          Low:
            (summary.summary.confidence["Low"] ?? 0) +
            (summary.summary.confidence["VeryLow"] ?? 0),
        },
      },
      trends: summary.trends.map((point) => ({
        date: formatDateLabel(point.day),
        tasks: point.tasks,
        hours: Number((numberFromDecimal(point.total_minutes) / 60).toFixed(1)),
        fec: numberFromDecimal(point.total_fec),
      })),
      scores,
      leaderboards: {
        team: leaderboardRows(summary.leaderboards.teams),
        project: leaderboardRows(summary.leaderboards.projects),
        framework: leaderboardRows(summary.leaderboards.frameworks),
        category: leaderboardRows(summary.leaderboards.categories),
        user: leaderboardRows(summary.leaderboards.users),
      },
      queue,
    };
  } catch (err) {
    if (allowFixtureFallback()) return fallbackData();
    throw err;
  }
}

export async function getScore(eventId: string): Promise<ScoreRow | null> {
  try {
    const workspaceId = getWorkspaceId();
    const response = await ingestFetch<{
      event_id: string;
      workspace_id: string;
      received_at: string;
      payload: Record<string, unknown>;
      latest_score: IngestEventItem["latest_score"];
    }>(
      `/v1/events/${encodeURIComponent(eventId)}?${workspaceQuery(workspaceId)}`,
    );
    return scoreRowFromEvent({
      event_id: response.event_id,
      workspace_id: response.workspace_id,
      spec_version: stringAt(response.payload, "spec_version", "1.0"),
      framework_source: stringAt(
        response.payload,
        "framework_source",
        "unknown",
      ),
      correlation_id: stringAt(response.payload, "correlation_id", "") || null,
      received_at: response.received_at,
      payload: response.payload,
      latest_score: response.latest_score,
    });
  } catch (err) {
    if (allowFixtureFallback()) {
      const data = fallbackData();
      return data.scores.find((score) => score.eventId === eventId) ?? null;
    }
    throw err;
  }
}

export async function getEventsPage(
  cursor?: string | null,
): Promise<ListEventsResponse | null> {
  try {
    const workspaceId = getWorkspaceId();
    const params = new URLSearchParams({
      workspace_id: workspaceId,
      limit: "25",
    });
    if (cursor) params.set("cursor", cursor);
    return await ingestFetch<ListEventsResponse>(
      `/v1/events?${params.toString()}`,
    );
  } catch {
    return null;
  }
}

export async function getAdminState(): Promise<AdminStateResponse | null> {
  try {
    return await ingestFetch<AdminStateResponse>(
      `/v1/admin/state?${workspaceQuery()}`,
    );
  } catch (err) {
    if (!allowFixtureFallback()) throw err;
    return null;
  }
}
