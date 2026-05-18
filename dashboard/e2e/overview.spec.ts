import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.describe("Overview page", () => {
  test("renders page heading and disclaimer", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await expect(page.getByText("labor-equivalent estimates")).toBeVisible();
    await expect(page.getByText("Total Tasks (7d)")).toBeVisible();
    await expect(page.getByText("Financial Equivalent Cost")).toBeVisible();
  });

  test("overview passes accessibility smoke", async ({ page }) => {
    await page.goto("/");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test("filter links and drill-down expose explainability", async ({
    page,
  }) => {
    await page.goto("/trends?range=30d");
    await expect(page.getByRole("heading", { name: "Trends" })).toBeVisible();
    await expect(page.getByRole("link", { name: "30d" })).toBeVisible();
    await page.getByRole("link", { name: "PRD section synthesis" }).click();
    await expect(
      page.getByRole("heading", { name: "PRD section synthesis" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Explainability Trace" }),
    ).toBeVisible();
    await expect(page.getByText("Base cognitive units")).toBeVisible();
  });

  test("settings persist across reload", async ({ page }) => {
    await page.goto("/settings");
    await page.getByLabel("Date range").selectOption("30d");
    await page.getByLabel("Table density").selectOption("compact");
    await page.reload();
    await expect(page.getByText("Saved: 30d / compact")).toBeVisible();
  });

  test("admin workspace settings save uses same-origin API route", async ({
    page,
  }) => {
    let called = false;
    await page.route("/api/admin/workspace", async (route) => {
      called = true;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          envelope_version: "1",
          workspace: {
            workspace_id: "ws_test",
            display_name: "Playwright Workspace",
            settings: { daily_event_quota: 42 },
          },
          scoring: {
            scoring_profile_id: "default",
            scoring_profile_version: "1.0.0",
            tier_set_id: "default",
            tier_set_version: "1.0.0",
            currency: "USD",
            feature_test_orchestration: true,
          },
          audit: [],
        }),
      });
    });
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "Admin Console" }),
    ).toBeVisible();
    await page.getByLabel("Display name").fill("Playwright Workspace");
    await page.getByLabel("Daily event quota").fill("42");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Workspace settings saved")).toBeVisible();
    expect(called).toBe(true);
  });

  test("admin calibration help page renders allowed state", async ({
    page,
  }) => {
    await page.goto("/admin/calibration");
    await expect(
      page.getByRole("heading", { name: "Calibration Guide" }),
    ).toBeVisible();
    await expect(page.getByText("Role: admin")).toBeVisible();
    await expect(page.getByText("Run the reference pack")).toBeVisible();
  });

  test("queue health page renders operational counters", async ({ page }) => {
    await page.goto("/queue");
    await expect(
      page.getByRole("heading", { name: "Queue Health" }),
    ).toBeVisible();
    await expect(page.getByText("Pending")).toBeVisible();
    await expect(page.getByText("DLQ")).toBeVisible();
  });

  test("queue health refresh uses same-origin API route", async ({ page }) => {
    await page.route("/api/queue/health?**", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          envelope_version: "1",
          workspace_id: "ws_test",
          worker_mode: "direct",
          queue_backend: "none",
          status: "direct",
          reason: "live refresh fixture",
          job_counts: {
            pending: 2,
            running: 1,
            failed: 0,
            dead_letter: 0,
            retries: 1,
          },
          processed_event_count: 9,
          latest_event_received_at: "2026-04-25T10:00:00Z",
          latest_score_created_at: "2026-04-25T10:00:01Z",
        }),
      });
    });
    await page.goto("/queue");
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByText("live refresh fixture")).toBeVisible();
    await expect(page.getByText("9")).toBeVisible();
  });

  test("event drill-down can call same-origin re-score route", async ({
    page,
  }) => {
    await page.route("/api/events/**/rescore", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          envelope_version: "1",
          event_id: "00000000-0000-4000-8000-000000000101",
          score: {
            final_estimated_minutes: "75.98",
            confidence_band: "High",
          },
        }),
      });
    });
    await page.goto("/events/00000000-0000-4000-8000-000000000101");
    await expect(
      page.getByRole("heading", { name: "Scoring Formula" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Re-score" }).click();
    await expect(page.getByText("75.98")).toBeVisible();
  });

  test("visual regression: overview", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("main")).toHaveScreenshot("overview-page.png");
  });

  test("visual regression: explainability", async ({ page }) => {
    await page.goto("/events/00000000-0000-4000-8000-000000000101");
    await expect(page.locator("main")).toHaveScreenshot(
      "explainability-page.png",
    );
  });
});

test.describe("Test Orchestration page", () => {
  test("renders page heading and fixture list", async ({ page }) => {
    await page.goto("/test-orchestration");
    await expect(
      page.getByRole("heading", { name: "Test Orchestration" }),
    ).toBeVisible();
    await expect(page.getByText("valid/01-prd-canonical.json")).toBeVisible();
  });

  test("Run button is disabled when no fixture selected", async ({ page }) => {
    await page.goto("/test-orchestration");
    const runButton = page.getByRole("button", { name: "Run" });
    await expect(runButton).toBeDisabled();
  });

  test("Run button enables after fixture selection", async ({ page }) => {
    await page.goto("/test-orchestration");
    await page.getByText("valid/01-prd-canonical.json").click();
    const runButton = page.getByRole("button", { name: "Run" });
    await expect(runButton).toBeEnabled();
  });

  test("Run button posts through same-origin API route", async ({ page }) => {
    let called = false;
    await page.route("/api/test/score-pipeline", async (route) => {
      called = true;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          envelope_version: "1",
          score: {
            scoring_version: "1.0.0",
            spec_version: "1.0",
            scoring_profile: "default-v1",
            category: "summarization",
            final_estimated_minutes: "64.00",
            estimated_hours: "1.07",
            estimated_days: "0.13",
            financial_equivalent_cost: "96.00",
            confidence_score: "0.91",
            confidence_band: "High",
            human_summary: "Golden fixture score.",
          },
        }),
      });
    });
    await page.goto("/test-orchestration");
    await page.getByText("valid/01-prd-canonical.json").click();
    await page.getByRole("button", { name: "Run" }).click();
    await expect(
      page.getByRole("heading", { name: "Score Result" }),
    ).toBeVisible();
    expect(called).toBe(true);
  });
});
