"use client";

import { useState } from "react";
import { RotateCw } from "lucide-react";

interface RescorePanelProps {
  eventId: string;
  workspaceId: string;
  allowed: boolean;
}

export function RescorePanel({ eventId, workspaceId, allowed }: RescorePanelProps) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function rescore() {
    setRunning(true);
    setResult(null);
    setError(null);
    try {
      if (!allowed) return;
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/rescore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspace_id: workspaceId }),
      });
      const body = (await response.json()) as Record<string, unknown> & { error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message ?? response.statusText);
      setResult(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="rounded-md border p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Re-score</h2>
          <p className="text-xs text-gray-500">Append a new score version for this event.</p>
        </div>
        <button
          type="button"
          onClick={() => void rescore()}
          disabled={!allowed || running}
          className="inline-flex items-center gap-2 rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RotateCw aria-hidden="true" className={running ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
          Re-score
        </button>
      </div>
      {!allowed && <p className="mt-3 text-sm text-amber-800">Analyst, admin, or owner role required</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {result && (
        <pre className="mt-4 max-h-80 overflow-auto rounded bg-gray-950 p-3 text-xs text-gray-50">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </section>
  );
}
