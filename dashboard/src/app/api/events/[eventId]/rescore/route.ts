import {
  proxyIngestResponse,
  getWorkspaceId,
  requireOperatorProxy,
} from "@/lib/ingest-client";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const denied = await requireOperatorProxy();
  if (denied) return denied;
  const { eventId } = await params;
  const body = (await request.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const workspaceId =
    typeof body["workspace_id"] === "string"
      ? body["workspace_id"]
      : getWorkspaceId();
  return proxyIngestResponse(
    `/v1/events/${encodeURIComponent(eventId)}/rescore`,
    {
      method: "POST",
      body: JSON.stringify({ ...body, workspace_id: workspaceId }),
    },
  );
}
