import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HeeczerClient } from "@cognizhi/heeczer-sdk";

import {
  activeTools,
  loadSkill,
  type SkillFixture,
} from "./skills/catalogue.js";
import {
  functionSchemas,
  TOOL_CONTRIBUTIONS,
  traceForTools,
  type ToolTraceEntry,
  type ToolName,
} from "./tools/catalogue.js";

const port = Number(process.env["CHATBOT_PORT"] ?? "8000");
const sdkVersion = process.env["CHATBOT_SDK_VERSION"] ?? "0.5.1";
const workspaceId = process.env["CHATBOT_WORKSPACE_ID"] ?? "local-test-js";
const scoringProfile = process.env["CHATBOT_SCORING_PROFILE"] ?? "default";
const client = new HeeczerClient({
  baseUrl: process.env["HEECZER_BASE_URL"] ?? "http://heeczer-ingest:8080",
  validateEvents: true,
});

interface ChatRequest {
  skill?: string;
  prompt?: string;
  provider?: string;
  turn?: number;
}

interface ProviderUsage {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  text: string;
  tool_names: ToolName[];
  retries: number;
  provider: string;
  model: string | null;
}

interface DerivedMetrics {
  tool_call_count: number;
  workflow_steps: number;
  retries: number;
  artifact_count: number;
  output_size_proxy: number;
  tokens_prompt: number;
  tokens_completion: number;
}

const uiTemplatePath =
  process.env["CHATBOT_UI_TEMPLATE"] ?? "/fixtures/ui/chat.html";
const providerFixtureRoot =
  process.env["PROVIDER_FIXTURE_DIR"] ?? "/fixtures/providers";
const sessionId = process.env["CHATBOT_SESSION_ID"] ?? randomUUID();

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {} as T;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

function html(res: ServerResponse): void {
  const body = renderUi("ai-heeczer JS stack", "node / js");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(body);
}

function renderUi(title: string, label: string): string {
  try {
    return readFileSync(uiTemplatePath, "utf8")
      .replace(/__STACK_TITLE__/g, title)
      .replace(/__STACK_LABEL__/g, label);
  } catch {
    return `<html><body><h1>${title}</h1></body></html>`;
  }
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function inferSkill(prompt: string): string {
  const lower = prompt.toLowerCase();
  if (
    /(failing ci|ci job|pipeline|build failure|workflow failure)/.test(lower)
  ) {
    return "ci_triage";
  }
  if (
    /(root cause|production incident|prod incident|outage|incident)/.test(lower)
  ) {
    return "rca";
  }
  if (/(compliance|policy decision|regulatory|audit finding)/.test(lower)) {
    return "compliance";
  }
  if (
    /(architecture plan|architecture review|system design|design review)/.test(
      lower,
    )
  ) {
    return "architecture";
  }
  if (/(summarize|summary|design doc|document)/.test(lower)) {
    return "doc_summary";
  }
  if (/(api client|code|patch|diff|implementation|generate)/.test(lower)) {
    return "code_gen";
  }
  return "doc_summary";
}

function resolveFixture(
  requestedSkill: string | undefined,
  prompt: string,
): SkillFixture {
  const resolvedSkill =
    !requestedSkill || requestedSkill === "auto"
      ? inferSkill(prompt)
      : requestedSkill;
  return loadSkill(resolvedSkill);
}

function parseMessageText(message: any): string | null {
  const content = message?.content;
  if (typeof content === "string" && content.trim()) {
    return content;
  }
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        if (typeof part?.content === "string") return part.content;
        return "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
    return text || null;
  }
  return null;
}

function parseProviderToolNames(payload: any): ToolName[] {
  const supported = new Set<ToolName>(
    Object.keys(TOOL_CONTRIBUTIONS) as ToolName[],
  );
  const names: ToolName[] = [];
  for (const toolCall of payload?.choices?.[0]?.message?.tool_calls ?? []) {
    const name = toolCall?.function?.name;
    if (supported.has(name)) names.push(name);
  }
  for (const item of payload?.output ?? []) {
    const name = item?.name ?? item?.function?.name ?? item?.call?.name;
    if (supported.has(name)) names.push(name);
  }
  return names;
}

function baseContextForSkill(skill: string): Record<string, unknown> {
  const base: Record<string, Record<string, unknown>> = {
    code_gen: {
      risk_class: "medium",
      human_in_loop: false,
      review_required: false,
    },
    rca: { risk_class: "high", human_in_loop: true, review_required: true },
    doc_summary: {
      risk_class: "medium",
      human_in_loop: true,
      review_required: true,
    },
    compliance: {
      risk_class: "high",
      human_in_loop: true,
      review_required: true,
      temperature: 0.0,
    },
    ci_triage: {
      risk_class: "low",
      human_in_loop: false,
      review_required: false,
    },
    architecture: {
      risk_class: "medium",
      human_in_loop: false,
      review_required: true,
    },
  };
  return { ...(base[skill] ?? fixtureSafeContext(skill)) };
}

function fixtureSafeContext(skill: string): Record<string, unknown> {
  try {
    return { ...loadSkill(skill).expected_event.context };
  } catch {
    return {
      risk_class: "medium",
      human_in_loop: false,
      review_required: false,
    };
  }
}

function riskRank(value: unknown): number {
  return value === "high"
    ? 3
    : value === "medium"
      ? 2
      : value === "low"
        ? 1
        : 0;
}

function maxRisk(
  left: unknown,
  right: "medium" | "high",
): "low" | "medium" | "high" {
  return riskRank(left) >= riskRank(right)
    ? (left as "low" | "medium" | "high")
    : right;
}

function riskCheckerScore(fixture: SkillFixture): number {
  const step = fixture.mock_script.find(
    (entry) => entry.tool === "risk_checker",
  );
  const score = step?.stub_output?.["risk_score"];
  return typeof score === "number" ? score : 0.7;
}

function contextForTurn(
  fixture: SkillFixture,
  toolNames: ToolName[],
): Record<string, unknown> {
  const context = baseContextForSkill(fixture.skill);
  if (toolNames.includes("plan_reviewer")) {
    context["review_required"] = true;
  }
  if (toolNames.includes("risk_checker")) {
    const risk = riskCheckerScore(fixture) >= 0.7 ? "high" : "medium";
    context["risk_class"] = maxRisk(context["risk_class"], risk);
  }
  context["tags"] = ["local-stack", "js", fixture.skill];
  return context;
}

function deriveMetrics(tools: ToolName[], retries: number): DerivedMetrics {
  return tools.reduce<DerivedMetrics>(
    (totals, toolName) => {
      const contribution = TOOL_CONTRIBUTIONS[toolName];
      totals.tool_call_count += contribution.tool_call_count;
      totals.workflow_steps += contribution.workflow_steps;
      totals.artifact_count += contribution.artifact_count;
      totals.output_size_proxy += contribution.output_size_proxy;
      totals.tokens_prompt += contribution.tokens_prompt;
      totals.tokens_completion += contribution.tokens_completion;
      return totals;
    },
    {
      tool_call_count: 0,
      workflow_steps: 0,
      retries,
      artifact_count: 0,
      output_size_proxy: 0,
      tokens_prompt: 0,
      tokens_completion: 0,
    },
  );
}

function tokenMetric(
  raw: number | null,
  toolContribution: number,
  provider: string,
): number | null {
  if (provider === "mock") return raw;
  return typeof raw === "number" ? raw + toolContribution : null;
}

function dashboardEventUrl(eventId: string): string | null {
  const baseUrl = process.env["CHATBOT_DASHBOARD_BASE_URL"]?.replace(/\/$/, "");
  if (!baseUrl) return null;
  return `${baseUrl}/events/${eventId}`;
}

async function callProvider(
  fixture: SkillFixture,
  prompt: string,
  provider: string,
  declaredTools: ToolName[],
): Promise<ProviderUsage> {
  if (provider === "mock") {
    return {
      prompt_tokens: fixture.expected_event.metrics["tokens_prompt_min"],
      completion_tokens:
        fixture.expected_event.metrics["tokens_completion_min"],
      text: `Mock ${fixture.skill} turn completed for: ${prompt}`,
      tool_names: declaredTools,
      retries: fixture.expected_event.metrics["retries"],
      provider,
      model: "mock-script/v1",
    };
  }

  if (provider === "openrouter" || provider === "gemini") {
    const isGemini = provider === "gemini";
    const apiKey =
      process.env[isGemini ? "GEMINI_API_KEY" : "OPENROUTER_API_KEY"];
    const model = process.env[isGemini ? "GEMINI_MODEL" : "OPENROUTER_MODEL"];
    if (!apiKey || !model || apiKey.includes("changeme")) {
      throw new Error(`${provider} requires an API key and model`);
    }
    const endpoint = isGemini
      ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
      : "https://openrouter.ai/api/v1/chat/completions";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: `Run the ${fixture.skill} local-stack scenario without revealing raw prompts.`,
          },
          { role: "user", content: prompt },
        ],
        tools: functionSchemas(declaredTools),
        tool_choice: "auto",
      }),
    });
    if (!response.ok)
      throw new Error(`${provider} returned HTTP ${response.status}`);
    const body = (await response.json()) as any;
    const toolNames = parseProviderToolNames(body);
    return {
      prompt_tokens: body.usage?.prompt_tokens ?? null,
      completion_tokens: body.usage?.completion_tokens ?? null,
      text:
        parseMessageText(body.choices?.[0]?.message) ??
        `${provider} completed ${fixture.skill}.`,
      tool_names: toolNames.length > 0 ? toolNames : declaredTools,
      retries: 0,
      provider,
      model,
    };
  }

  if (provider === "local") {
    const baseUrl =
      process.env["LOCAL_MODEL_BASE_URL"] ?? "http://ollama:11434";
    const model = process.env["LOCAL_MODEL"] ?? "llama3.2:1b";
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!response.ok)
      throw new Error(`local model returned HTTP ${response.status}`);
    const body = (await response.json()) as any;
    return {
      prompt_tokens: null,
      completion_tokens: null,
      text: body.message?.content ?? "Local model completed.",
      tool_names: declaredTools,
      retries: 0,
      provider,
      model,
    };
  }

  throw new Error(`unsupported provider ${provider}`);
}

function buildEvent(
  fixture: SkillFixture,
  usage: ProviderUsage,
  toolTrace: ToolTraceEntry[],
  prompt: string,
  turn: number,
  startedAt: number,
) {
  const metrics = deriveMetrics(
    toolTrace.map((entry) => entry.tool_name),
    usage.retries,
  );
  const tokensPrompt = tokenMetric(
    usage.prompt_tokens,
    metrics.tokens_prompt,
    usage.provider,
  );
  const tokensCompletion = tokenMetric(
    usage.completion_tokens,
    metrics.tokens_completion,
    usage.provider,
  );
  const traceNames = toolTrace.map((entry) => entry.tool_name);
  const context = contextForTurn(fixture, traceNames);
  const projectId = process.env["CHATBOT_PROJECT_ID"];
  return {
    spec_version: "1.0",
    event_id: randomUUID(),
    correlation_id: `${sessionId}:${turn}`,
    timestamp: new Date().toISOString(),
    framework_source: "chatbot-js",
    workspace_id: workspaceId,
    ...(projectId ? { project_id: projectId } : {}),
    identity: {
      user_id: process.env["CHATBOT_USER_ID"] ?? `user-${sdkVersion}`,
      team_id: process.env["CHATBOT_TEAM_ID"] ?? "local-sdk-stacks",
    },
    task: {
      name: `${fixture.skill}: turn ${turn} (${hashText(prompt).slice(0, 8)})`,
      ...fixture.expected_event.task,
    },
    metrics: {
      duration_ms: Math.max(1, Date.now() - startedAt),
      tokens_prompt: tokensPrompt,
      tokens_completion: tokensCompletion,
      tool_call_count: metrics.tool_call_count,
      workflow_steps: metrics.workflow_steps,
      retries: metrics.retries,
      artifact_count: metrics.artifact_count,
      output_size_proxy: Number(metrics.output_size_proxy.toFixed(1)),
    },
    context,
    meta: {
      sdk_language: "node",
      sdk_version: sdkVersion,
      scoring_profile: scoringProfile,
      extensions: {
        "chatbot.skill": fixture.skill,
        "chatbot.turn": turn,
        "chatbot.tool_trace": traceNames,
        "chatbot.provider": usage.provider,
        "chatbot.model": usage.model,
        "chatbot.user_sha256": hashText(prompt),
        "chatbot.assistant_sha256": hashText(usage.text),
        "chatbot.user_chars": prompt.length,
        "chatbot.assistant_chars": usage.text.length,
      },
    },
  };
}

async function handleProviderFixtureCheck(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson<{ provider_fixture?: string }>(req);
  const fixtureName = body.provider_fixture ?? "openrouter-tool-call";
  if (!/^[a-z0-9._-]+$/i.test(fixtureName)) {
    return json(res, 400, { ok: false, error: "invalid provider fixture" });
  }
  const fixture = JSON.parse(
    readFileSync(`${providerFixtureRoot}/${fixtureName}.json`, "utf8"),
  ) as any;
  const payload = fixture.payload;
  const message = payload?.choices?.[0]?.message ?? {};
  const usage = payload?.usage ?? {};
  return json(res, 200, {
    ok: true,
    provider: fixture.provider,
    text: parseMessageText(message),
    tool_names: parseProviderToolNames(payload),
    prompt_tokens: usage.prompt_tokens ?? null,
    completion_tokens: usage.completion_tokens ?? null,
  });
}

async function handleChat(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson<ChatRequest>(req);
  const startedAt = Date.now();
  const prompt = body.prompt ?? "Summarize this local SDK stack.";
  const fixture = resolveFixture(body.skill, prompt);
  const provider = body.provider ?? process.env["LLM_PROVIDER"] ?? "mock";
  const turn = Math.max(1, body.turn ?? 1);
  const declaredTools = activeTools(fixture);
  const usage = await callProvider(fixture, prompt, provider, declaredTools);
  const selectedTools =
    usage.tool_names.length > 0 ? usage.tool_names : declaredTools;
  const toolTrace = traceForTools(selectedTools);
  const event = buildEvent(fixture, usage, toolTrace, prompt, turn, startedAt);
  const submission = await client.ingestEvent({ workspaceId, event });
  json(res, 200, {
    ok: true,
    skill: fixture.skill,
    provider,
    model: usage.model,
    turn,
    event_id: submission.event_id,
    reply: usage.text,
    tool_trace: toolTrace,
    event,
    score_result: submission.score,
    dashboard_event_url: dashboardEventUrl(submission.event_id),
  });
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      if (req.method === "GET" && req.url === "/healthz")
        return json(res, 200, { ok: true });
      if (req.method === "GET" && req.url === "/") return html(res);
      if (req.method === "POST" && req.url === "/chat")
        return await handleChat(req, res);
      if (req.method === "POST" && req.url === "/provider-fixture-check")
        return await handleProviderFixtureCheck(req, res);
      return json(res, 404, { ok: false, error: "not_found" });
    } catch (error) {
      return json(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  })();
});

server.listen(port, "0.0.0.0", () => {
  console.log(`heeczer JS chatbot listening on ${port}`);
});
