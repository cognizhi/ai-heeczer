import { afterEach, describe, expect, test, vi } from "vitest";
import { POST as postScorePipeline } from "../test/score-pipeline/route";
import { PATCH as patchAdminWorkspace } from "../admin/workspace/route";
import { GET as getDashboardSummary } from "../dashboard/summary/route";
import { POST as postRescore } from "../events/[eventId]/rescore/route";
import { GET as getQueueHealth } from "../queue/health/route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stubIngest() {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubEnv("HEECZER_INGEST_URL", "http://ingest:8080");
  vi.stubEnv("HEECZER_API_KEY", "secret-key");
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("dashboard ingest proxy routes", () => {
  test("score pipeline requires operator role and forwards tester/auth headers", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_ROLE", "analyst");

    const response = await postScorePipeline(
      new Request("http://dashboard.local/api/test/score-pipeline", {
        method: "POST",
        body: JSON.stringify({ event: {} }),
      }),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://ingest:8080/v1/test/score-pipeline",
      expect.objectContaining({ method: "POST" }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get("x-heeczer-api-key")).toBe("secret-key");
    expect(headers.get("x-heeczer-tester")).toBe("1");
  });

  test("score pipeline denies viewer role before proxying", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_ROLE", "viewer");

    const response = await postScorePipeline(
      new Request("http://dashboard.local/api/test/score-pipeline", {
        method: "POST",
        body: JSON.stringify({ event: {} }),
      }),
    );

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("admin workspace patch requires admin role and forwards admin/auth headers", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_ROLE", "admin");

    const response = await patchAdminWorkspace(
      new Request("http://dashboard.local/api/admin/workspace", {
        method: "PATCH",
        body: JSON.stringify({
          workspace_id: "ws_test",
          display_name: "Local",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://ingest:8080/v1/admin/workspace",
      expect.objectContaining({ method: "PATCH" }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get("x-heeczer-api-key")).toBe("secret-key");
    expect(headers.get("x-heeczer-admin")).toBe("1");
  });

  test("rescore denies viewer role before proxying", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_ROLE", "viewer");

    const response = await postRescore(
      new Request("http://dashboard.local/api/events/evt-1/rescore", {
        method: "POST",
        body: JSON.stringify({ workspace_id: "ws_test" }),
      }),
      { params: Promise.resolve({ eventId: "evt-1" }) },
    );

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("rescore forwards analyst request to ingest event route", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_ROLE", "analyst");

    const response = await postRescore(
      new Request("http://dashboard.local/api/events/evt-1/rescore", {
        method: "POST",
        body: JSON.stringify({ workspace_id: "ws_test" }),
      }),
      { params: Promise.resolve({ eventId: "evt-1" }) },
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://ingest:8080/v1/events/evt-1/rescore",
      expect.objectContaining({ method: "POST" }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get("x-heeczer-api-key")).toBe("secret-key");
  });

  test("queue and summary proxies include workspace and auth headers", async () => {
    const fetchMock = stubIngest();
    vi.stubEnv("HEECZER_DASHBOARD_WORKSPACE_ID", "ws_dash");

    const queueResponse = await getQueueHealth(
      new Request("http://dashboard.local/api/queue/health"),
    );
    const summaryResponse = await getDashboardSummary(
      new Request("http://dashboard.local/api/dashboard/summary?workspace_id=ws_query"),
    );

    expect(queueResponse.status).toBe(200);
    expect(summaryResponse.status).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://ingest:8080/v1/queue/health?workspace_id=ws_dash",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "http://ingest:8080/v1/dashboard/summary?workspace_id=ws_query",
    );
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit;
      const headers = init.headers as Headers;
      expect(headers.get("x-heeczer-api-key")).toBe("secret-key");
    }
  });
});
