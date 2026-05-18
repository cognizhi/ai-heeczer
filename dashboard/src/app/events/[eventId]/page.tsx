import { notFound } from "next/navigation";
import { ConfidenceBadge } from "@/components/confidence-badge";
import { MetricCard } from "@/components/metric-card";
import { RescorePanel } from "@/components/rescore-panel";
import { getScore } from "@/lib/dashboard-data";
import { canOperate, getDashboardSession } from "@/lib/session";

function recordAt(value: Record<string, unknown> | null, key: string): Record<string, unknown> {
  const child = value?.[key];
  return child && typeof child === "object" && !Array.isArray(child)
    ? (child as Record<string, unknown>)
    : {};
}

function rowsFor(value: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(value).map(([key, child]) => [key, String(child)]);
}

function decimalValues(value: Record<string, unknown>): number[] {
  return Object.values(value)
    .map((child) => Number(child))
    .filter((child) => Number.isFinite(child));
}

function decimalSum(value: Record<string, unknown>): string {
  const sum = decimalValues(value).reduce((total, child) => total + child, 0);
  return sum.toFixed(2);
}

function decimalProduct(value: Record<string, unknown>): string {
  const values = decimalValues(value);
  const product = values.reduce((total, child) => total * child, 1);
  return (values.length > 0 ? product : 1).toFixed(4);
}

function extensionArray(event: Record<string, unknown>, key: string): unknown[] {
  const meta = recordAt(event, "meta");
  const extensions = recordAt(meta, "extensions");
  const value = extensions[key];
  return Array.isArray(value) ? value : [];
}

export default async function EventDrilldownPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const session = await getDashboardSession();
  const score = await getScore(eventId);
  if (!score) notFound();
  const allowed = canOperate(session.role);
  const bcu = recordAt(score.scoreResult, "bcu_breakdown");
  const context = recordAt(score.scoreResult, "context_multiplier");
  const tier = recordAt(score.scoreResult, "tier");
  const toolTrace = extensionArray(score.event, "chatbot.tool_trace");
  const totalBcu = decimalSum(bcu);
  const contextProduct = decimalProduct(context);
  const finalMinutes = String(score.scoreResult?.["final_estimated_minutes"] ?? score.minutes.toFixed(2));
  const finalHours = String(score.scoreResult?.["estimated_hours"] ?? (score.minutes / 60).toFixed(2));
  const finalDays = String(score.scoreResult?.["estimated_days"] ?? (score.minutes / 480).toFixed(2));
  const tierDivisor = String(tier["multiplier"] ?? "n/a");
  const hourlyRate = String(tier["hourly_rate"] ?? "n/a");
  const fec = String(score.scoreResult?.["financial_equivalent_cost"] ?? score.fec.toFixed(2));
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{score.task}</h1>
          <p className="text-sm text-gray-500">{score.eventId}</p>
        </div>
        <ConfidenceBadge band={score.confidence} />
      </div>
      <section className="grid gap-4 sm:grid-cols-3">
        <MetricCard label="Effort" value={(score.minutes / 60).toFixed(1)} unit="hours" disclaimer="labor-equivalent estimate" />
        <MetricCard label="Financial Equivalent Cost" value={`$${score.fec.toLocaleString()}`} unit="USD" disclaimer="labor-equivalent estimate" />
        <MetricCard label="Category" value={score.category} />
      </section>
      <section className="rounded-md border p-4">
        <h2 className="mb-3 text-sm font-semibold">Explainability Trace</h2>
        <dl className="divide-y text-sm">
          {score.trace.map((item) => (
            <div key={item.label} className="grid gap-2 py-3 sm:grid-cols-3">
              <dt className="font-medium text-gray-600">{item.label}</dt>
              <dd className="sm:col-span-2">{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="rounded-md border p-4">
        <h2 className="mb-3 text-sm font-semibold">Scoring Formula</h2>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs uppercase text-gray-500">Workspace</dt>
            <dd className="font-medium">{score.workspaceId}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Correlation</dt>
            <dd className="font-medium">{score.correlationId ?? "none"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Framework</dt>
            <dd className="font-medium">{score.framework}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Timestamp</dt>
            <dd className="font-medium">{score.timestamp}</dd>
          </div>
        </dl>
        <dl className="mt-4 grid gap-3 rounded-md border p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs uppercase text-gray-500">Total BCU</dt>
            <dd className="font-medium">{totalBcu}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Context product</dt>
            <dd className="font-medium">{contextProduct}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Tier divisor</dt>
            <dd className="font-medium">{tierDivisor}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Hourly rate</dt>
            <dd className="font-medium">{hourlyRate}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Final minutes</dt>
            <dd className="font-medium">{finalMinutes}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Final hours</dt>
            <dd className="font-medium">{finalHours}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">Final days</dt>
            <dd className="font-medium">{finalDays}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase text-gray-500">FEC</dt>
            <dd className="font-medium">${fec} labor-equivalent estimate</dd>
          </div>
        </dl>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="overflow-hidden rounded-md border">
            <h3 className="border-b bg-gray-50 px-3 py-2 text-xs font-semibold uppercase text-gray-500">BCU Components</h3>
            <table className="w-full text-sm">
              <tbody className="divide-y">
                {rowsFor(bcu).map(([label, value]) => (
                  <tr key={label}>
                    <td className="p-2 font-medium">{label}</td>
                    <td className="p-2 text-right">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="overflow-hidden rounded-md border">
            <h3 className="border-b bg-gray-50 px-3 py-2 text-xs font-semibold uppercase text-gray-500">Multipliers And Rate</h3>
            <dl className="divide-y text-sm">
              <div className="grid grid-cols-2 gap-3 p-2">
                <dt className="font-medium">Category</dt>
                <dd className="text-right">{String(score.scoreResult?.["category_multiplier"] ?? "n/a")}</dd>
              </div>
              {rowsFor(context).map(([label, value]) => (
                <div key={label} className="grid grid-cols-2 gap-3 p-2">
                  <dt className="font-medium">{label}</dt>
                  <dd className="text-right">{value}</dd>
                </div>
              ))}
              {rowsFor(tier).map(([label, value]) => (
                <div key={label} className="grid grid-cols-2 gap-3 p-2">
                  <dt className="font-medium">tier.{label}</dt>
                  <dd className="text-right">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
        {score.scoreResult && (
          <pre className="mt-4 max-h-96 overflow-auto rounded bg-gray-950 p-3 text-xs text-gray-50">
            {JSON.stringify(score.scoreResult, null, 2)}
          </pre>
        )}
      </section>
      <section className="rounded-md border p-4">
        <h2 className="mb-3 text-sm font-semibold">Persisted Tool Trace</h2>
        {toolTrace.length > 0 ? (
          <pre className="max-h-80 overflow-auto rounded bg-gray-950 p-3 text-xs text-gray-50">
            {JSON.stringify(toolTrace, null, 2)}
          </pre>
        ) : (
          <p className="text-sm text-gray-500">No tool trace extension was persisted for this event.</p>
        )}
      </section>
      <section className="rounded-md border p-4">
        <h2 className="mb-3 text-sm font-semibold">Persisted Event Payload</h2>
        <pre className="max-h-96 overflow-auto rounded bg-gray-950 p-3 text-xs text-gray-50">
          {JSON.stringify(score.event, null, 2)}
        </pre>
      </section>
      <RescorePanel eventId={score.eventId} workspaceId={score.workspaceId} allowed={allowed} />
    </div>
  );
}
