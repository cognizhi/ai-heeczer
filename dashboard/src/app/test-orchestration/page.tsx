/**
 * Test Orchestration view — fixture browser → pipeline runner → golden diff.
 * ADR-0012 / plan 0010.
 */
import { TestOrchestrationWorkspace } from "@/components/test-orchestration/test-orchestration-workspace";
import { canOperate, getDashboardSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function TestOrchestrationPage() {
  const session = await getDashboardSession();
  const allowed = canOperate(session.role);

  return (
    <div className="space-y-6">
      <section>
        <h1 className="mb-1 text-2xl font-bold tracking-tight">
          Test Orchestration
        </h1>
      </section>
      <TestOrchestrationWorkspace allowed={allowed} />
    </div>
  );
}
