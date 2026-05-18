import Link from "next/link";
import { AdminWorkspacePanel } from "@/components/admin-workspace-panel";
import { getAdminState } from "@/lib/dashboard-data";
import { getWorkspaceId } from "@/lib/ingest-client";
import { canAdmin, getDashboardSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const session = await getDashboardSession();
  const allowed = canAdmin(session.role);
  const workspaceId = getWorkspaceId();
  const adminState = allowed ? await getAdminState() : null;
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Admin Console</h1>
        <span className="rounded-md border px-3 py-1 text-sm">Role: {session.role}</span>
      </div>
      {!allowed && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Admin or owner role required</p>}
      <AdminWorkspacePanel initialState={adminState} allowed={allowed} workspaceId={workspaceId} />
      <section className="rounded-md border p-4">
        <h2 className="mb-3 text-sm font-semibold">Active Scoring Defaults</h2>
        {adminState ? (
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-xs uppercase text-gray-500">Profile</dt>
              <dd className="font-medium">{adminState.scoring.scoring_profile_id} / {adminState.scoring.scoring_profile_version}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-gray-500">Tier set</dt>
              <dd className="font-medium">{adminState.scoring.tier_set_id} / {adminState.scoring.tier_set_version}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-gray-500">Currency</dt>
              <dd className="font-medium">{adminState.scoring.currency}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase text-gray-500">Test orchestration</dt>
              <dd className="font-medium">{adminState.scoring.feature_test_orchestration ? "enabled" : "disabled"}</dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm text-gray-500">Scoring defaults are unavailable until ingest is reachable.</p>
        )}
      </section>
      <section className="overflow-hidden rounded-md border">
        <h2 className="border-b bg-gray-50 px-4 py-3 text-sm font-semibold">Recent Audit Log</h2>
        {adminState && adminState.audit.length > 0 ? (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr><th className="p-3">Action</th><th className="p-3">Actor</th><th className="p-3">Target</th><th className="p-3">Created</th></tr>
            </thead>
            <tbody className="divide-y">
              {adminState.audit.map((row) => (
                <tr key={row.audit_id}>
                  <td className="p-3 font-medium">{row.action}</td>
                  <td className="p-3">{row.actor}</td>
                  <td className="p-3">{row.target_id ?? row.target_table ?? "none"}</td>
                  <td className="p-3">{row.created_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="p-4 text-sm text-gray-500">No audit rows are available for this workspace yet.</p>
        )}
      </section>
      <section className="rounded-md border p-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-semibold">Calibration Guide</h2>
          {allowed ? (
            <Link
              href="/admin/calibration"
              className="rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white"
            >
              Open
            </Link>
          ) : (
            <button disabled className="rounded bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">
              Open
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
