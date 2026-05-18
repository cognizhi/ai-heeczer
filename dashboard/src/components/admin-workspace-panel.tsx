"use client";

import { useState } from "react";
import { Save } from "lucide-react";
import type { AdminStateResponse } from "@/lib/ingest-client";

interface AdminWorkspacePanelProps {
  initialState: AdminStateResponse | null;
  allowed: boolean;
  workspaceId: string;
}

function quotaFromState(state: AdminStateResponse | null): number {
  const value = state?.workspace.settings["daily_event_quota"];
  return typeof value === "number" ? value : -1;
}

export function AdminWorkspacePanel({ initialState, allowed, workspaceId }: AdminWorkspacePanelProps) {
  const [state, setState] = useState(initialState);
  const [displayName, setDisplayName] = useState(initialState?.workspace.display_name ?? workspaceId);
  const [quota, setQuota] = useState(quotaFromState(initialState));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const response = await fetch("/api/admin/workspace", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspace_id: workspaceId,
          display_name: displayName,
          daily_event_quota: quota,
        }),
      });
      const body = (await response.json()) as AdminStateResponse & { error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message ?? response.statusText);
      setState(body);
      setMessage("Workspace settings saved");
      window.setTimeout(() => window.location.reload(), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-md border p-4">
      <div className="mb-4 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold">Workspace Overrides</h2>
          <p className="text-xs text-gray-500">{state?.workspace.workspace_id ?? workspaceId}</p>
        </div>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!allowed || saving}
          className="inline-flex items-center gap-2 rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Save aria-hidden="true" className="h-4 w-4" />
          Save
        </button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Display name</span>
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            disabled={!allowed}
            className="w-full rounded border px-3 py-2 disabled:bg-gray-50"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Daily event quota</span>
          <input
            type="number"
            min={-1}
            value={quota}
            onChange={(event) => setQuota(Number(event.target.value))}
            disabled={!allowed}
            className="w-full rounded border px-3 py-2 disabled:bg-gray-50"
          />
        </label>
      </div>
      {message && <p className="mt-3 text-sm text-green-700">{message}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {!state && <p className="mt-3 text-xs text-gray-500">Admin state is unavailable until ingest is reachable.</p>}
    </section>
  );
}
