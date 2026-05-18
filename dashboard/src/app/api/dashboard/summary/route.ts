import {
  getWorkspaceId,
  proxyIngestResponse,
  workspaceQuery,
} from "@/lib/ingest-client";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const workspaceId = url.searchParams.get("workspace_id") ?? getWorkspaceId();
  return proxyIngestResponse(
    `/v1/dashboard/summary?${workspaceQuery(workspaceId)}`,
  );
}
