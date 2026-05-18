import { proxyIngestResponse, requireAdminProxy } from "@/lib/ingest-client";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const denied = await requireAdminProxy();
  if (denied) return denied;
  const body = await request.text();
  return proxyIngestResponse(
    "/v1/admin/workspace",
    { method: "PATCH", body },
    { admin: true },
  );
}
