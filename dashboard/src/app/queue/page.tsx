import { QueueHealthPanel } from "@/components/queue-health-panel";
import { getDashboardData } from "@/lib/dashboard-data";

export default async function QueuePage() {
  const data = await getDashboardData();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">Queue Health</h1>
      <QueueHealthPanel initial={data.queue} workspaceId={data.workspaceId} />
    </div>
  );
}
