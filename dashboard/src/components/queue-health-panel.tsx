"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { StatusPill } from "./status-pill";
import type { QueueSnapshot } from "@/lib/dashboard-data";
import type { QueueHealthResponse } from "@/lib/ingest-client";

interface QueueHealthPanelProps {
  initial: QueueSnapshot;
  workspaceId: string;
}

function fromResponse(response: QueueHealthResponse): QueueSnapshot {
  const counts = response.job_counts;
  return {
    metrics: [
      { label: "Pending", value: counts.pending.toLocaleString(), state: counts.pending > 0 ? "warn" : "good" },
      { label: "Running", value: counts.running.toLocaleString(), state: "good" },
      { label: "Retries", value: counts.retries.toLocaleString(), state: counts.retries > 0 ? "warn" : "good" },
      { label: "DLQ", value: counts.dead_letter.toLocaleString(), state: counts.dead_letter > 0 ? "bad" : "good" },
      { label: "Processed", value: response.processed_event_count.toLocaleString(), state: "good" },
    ],
    workerMode: response.worker_mode,
    queueBackend: response.queue_backend,
    status: response.status,
    reason: response.reason,
    latestEventReceivedAt: response.latest_event_received_at,
    latestScoreCreatedAt: response.latest_score_created_at,
  };
}

export function QueueHealthPanel({ initial, workspaceId }: QueueHealthPanelProps) {
  const [snapshot, setSnapshot] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      const response = await fetch(`/api/queue/health?workspace_id=${encodeURIComponent(workspaceId)}`, {
        cache: "no-store",
      });
      const body = (await response.json()) as QueueHealthResponse & { error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message ?? response.statusText);
      setSnapshot(fromResponse(body));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium">{snapshot.status}</p>
          <p className="text-xs text-gray-500">{snapshot.reason}</p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          Refresh
        </button>
      </div>
      {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {snapshot.metrics.map((metric) => (
          <div key={metric.label} className="rounded-md border p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium uppercase text-gray-500">{metric.label}</span>
              <StatusPill state={metric.state} />
            </div>
            <p className="mt-2 text-2xl font-bold">{metric.value}</p>
          </div>
        ))}
      </section>
      <dl className="grid gap-3 rounded-md border p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs uppercase text-gray-500">Worker mode</dt>
          <dd className="font-medium">{snapshot.workerMode}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-gray-500">Queue backend</dt>
          <dd className="font-medium">{snapshot.queueBackend}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-gray-500">Latest event</dt>
          <dd className="font-medium">{snapshot.latestEventReceivedAt ?? "none"}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-gray-500">Latest score</dt>
          <dd className="font-medium">{snapshot.latestScoreCreatedAt ?? "none"}</dd>
        </div>
      </dl>
    </div>
  );
}
