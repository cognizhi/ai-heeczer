import { proxyIngestResponse, requireOperatorProxy } from "@/lib/ingest-client";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await requireOperatorProxy();
  if (denied) return denied;
  const body = await request.text();
  return proxyIngestResponse(
    "/v1/test/score-pipeline",
    { method: "POST", body },
    { tester: true },
  );
}
