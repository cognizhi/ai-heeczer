package com.cognizhi.heeczer.teststack;

import com.cognizhi.heeczer.teststack.skills.SkillCatalogue;
import com.cognizhi.heeczer.teststack.tools.Catalogue;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.github.cognizhi.heeczer.HeeczerClient;
import io.github.cognizhi.heeczer.IngestEventResponse;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class App {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String WORKSPACE_ID = env("CHATBOT_WORKSPACE_ID", "local-test-java");
    private static final String SCORING_PROFILE = env("CHATBOT_SCORING_PROFILE", "default");
    private static final String UI_TEMPLATE_PATH = env("CHATBOT_UI_TEMPLATE", "/fixtures/ui/chat.html");
    private static final String PROVIDER_FIXTURE_DIR = env("PROVIDER_FIXTURE_DIR", "/fixtures/providers");
    private static final String SESSION_ID = env("CHATBOT_SESSION_ID", UUID.randomUUID().toString());
    private static final HeeczerClient HEECZER = new HeeczerClient.Builder(
            env("HEECZER_BASE_URL", "http://heeczer-ingest:8080")).build();
    private static final Map<String, MetricContribution> TOOL_METRICS = Map.of(
            "web_search", new MetricContribution(1, 1, 500, 0, 0, 0.0),
            "code_executor", new MetricContribution(1, 1, 0, 0, 1, 0.5),
            "document_reader", new MetricContribution(1, 1, 2000, 0, 0, 0.0),
            "data_analyst", new MetricContribution(1, 0, 0, 800, 1, 1.0),
            "plan_reviewer", new MetricContribution(1, 1, 0, 0, 0, 0.0),
            "risk_checker", new MetricContribution(1, 0, 0, 0, 0, 0.0),
            "summarizer", new MetricContribution(1, 0, 0, 0, 1, 0.8),
            "diff_generator", new MetricContribution(1, 0, 0, 0, 1, 0.3));

    private App() {
    }

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(env("CHATBOT_PORT", "8000"));
        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 0);
        server.createContext("/healthz", App::healthz);
        server.createContext("/chat", App::chat);
        server.createContext("/provider-fixture-check", App::providerFixtureCheck);
        server.createContext("/", App::root);
        server.start();
        System.out.println("heeczer Java chatbot listening on " + port);
    }

    private static void healthz(HttpExchange exchange) throws IOException {
        writeJson(exchange, 200, Map.of("ok", true));
    }

    private static void root(HttpExchange exchange) throws IOException {
        String html = renderUi("ai-heeczer Java stack", "java / httpserver");
        byte[] payload = html.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("content-type", "text/html; charset=utf-8");
        exchange.sendResponseHeaders(200, payload.length);
        try (OutputStream body = exchange.getResponseBody()) {
            body.write(payload);
        }
    }

    private static void chat(HttpExchange exchange) throws IOException {
        if (!"POST".equals(exchange.getRequestMethod())) {
            writeJson(exchange, 405, Map.of("ok", false));
            return;
        }
        try {
            JsonNode request = readRequest(exchange);
            String provider = text(request, "provider", env("LLM_PROVIDER", "mock"));
            String prompt = text(request, "prompt", "Summarize this local SDK stack.");
            int turn = Math.max(1, request.path("turn").asInt(1));
            JsonNode fixture = resolveFixture(text(request, "skill", null), prompt);
            long startedAt = System.currentTimeMillis();
            List<String> declaredTools = SkillCatalogue.activeTools(fixture);
            ProviderUsage usage = callProvider(fixture, prompt, provider, declaredTools);
            List<String> selectedTools = usage.toolNames().isEmpty() ? declaredTools : usage.toolNames();
            List<Catalogue.ToolTraceEntry> toolTrace = Catalogue.traceForTools(selectedTools);
            ObjectNode event = buildEvent(fixture, usage, toolTrace, prompt, turn, startedAt);
            IngestEventResponse submission = HEECZER.ingestEvent(WORKSPACE_ID, event);
            JsonNode scoreResult = MAPPER.readTree(submission.score.toJson());
            Map<String, Object> response = new LinkedHashMap<>();
            response.put("ok", true);
            response.put("skill", fixture.path("skill").asText());
            response.put("provider", provider);
            response.put("model", usage.model());
            response.put("turn", turn);
            response.put("event_id", submission.eventId);
            response.put("reply", usage.text);
            response.put("tool_trace", toolTrace);
            response.put("event", event);
            response.put("score_result", scoreResult);
            response.put("dashboard_event_url", dashboardEventUrl(submission.eventId));
            writeJson(exchange, 200, response);
        } catch (Exception error) {
            writeJson(exchange, 500, Map.of("ok", false, "error", error.getMessage()));
        }
    }

    private static String renderUi(String title, String label) {
        try {
            return Files.readString(Path.of(UI_TEMPLATE_PATH), StandardCharsets.UTF_8)
                    .replace("__STACK_TITLE__", title)
                    .replace("__STACK_LABEL__", label);
        } catch (IOException error) {
            return "<html><body><h1>" + title + "</h1></body></html>";
        }
    }

    private static String hashText(String input) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hashed = digest.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder builder = new StringBuilder(hashed.length * 2);
            for (byte value : hashed) {
                builder.append(String.format("%02x", value));
            }
            return builder.toString();
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private static String inferSkill(String prompt) {
        String lower = prompt.toLowerCase();
        if (containsAny(lower, "failing ci", "ci job", "pipeline", "workflow failure", "build failure")) {
            return "ci_triage";
        }
        if (containsAny(lower, "root cause", "production incident", "prod incident", "outage", "incident")) {
            return "rca";
        }
        if (containsAny(lower, "compliance", "policy decision", "regulatory", "audit finding")) {
            return "compliance";
        }
        if (containsAny(lower, "architecture plan", "architecture review", "system design", "design review")) {
            return "architecture";
        }
        if (containsAny(lower, "summarize", "summary", "design doc", "document")) {
            return "doc_summary";
        }
        if (containsAny(lower, "api client", "code", "patch", "diff", "implementation", "generate")) {
            return "code_gen";
        }
        return "doc_summary";
    }

    private static boolean containsAny(String input, String... tokens) {
        return Arrays.stream(tokens).anyMatch(input::contains);
    }

    private static JsonNode resolveFixture(String requestedSkill, String prompt) throws IOException {
        if (requestedSkill == null || requestedSkill.isBlank() || "auto".equals(requestedSkill)) {
            return SkillCatalogue.load(inferSkill(prompt));
        }
        return SkillCatalogue.load(requestedSkill);
    }

    private static String parseMessageText(JsonNode message) {
        JsonNode content = message.path("content");
        if (content.isTextual() && !content.asText().isBlank()) {
            return content.asText();
        }
        if (!content.isArray()) {
            return "";
        }
        List<String> parts = new ArrayList<>();
        for (JsonNode part : content) {
            if (part.isTextual() && !part.asText().isBlank()) {
                parts.add(part.asText());
            } else if (part.path("text").isTextual() && !part.path("text").asText().isBlank()) {
                parts.add(part.path("text").asText());
            } else if (part.path("content").isTextual() && !part.path("content").asText().isBlank()) {
                parts.add(part.path("content").asText());
            }
        }
        return String.join("\n", parts).trim();
    }

    private static List<String> parseProviderToolNames(JsonNode payload) {
        List<String> names = new ArrayList<>();
        for (JsonNode toolCall : payload.path("choices").path(0).path("message").path("tool_calls")) {
            String name = toolCall.path("function").path("name").asText();
            if (TOOL_METRICS.containsKey(name)) {
                names.add(name);
            }
        }
        for (JsonNode item : payload.path("output")) {
            String name = item.path("name").asText();
            if (name.isBlank()) {
                name = item.path("function").path("name").asText();
            }
            if (name.isBlank()) {
                name = item.path("call").path("name").asText();
            }
            if (TOOL_METRICS.containsKey(name)) {
                names.add(name);
            }
        }
        return names;
    }

    private static ObjectNode baseContextForSkill(String skill) {
        ObjectNode context = MAPPER.createObjectNode();
        switch (skill) {
            case "rca" -> {
                context.put("risk_class", "high");
                context.put("human_in_loop", true);
                context.put("review_required", true);
            }
            case "doc_summary" -> {
                context.put("risk_class", "medium");
                context.put("human_in_loop", true);
                context.put("review_required", true);
            }
            case "compliance" -> {
                context.put("risk_class", "high");
                context.put("human_in_loop", true);
                context.put("review_required", true);
                context.put("temperature", 0.0);
            }
            case "ci_triage" -> {
                context.put("risk_class", "low");
                context.put("human_in_loop", false);
                context.put("review_required", false);
            }
            case "architecture" -> {
                context.put("risk_class", "medium");
                context.put("human_in_loop", false);
                context.put("review_required", true);
            }
            default -> {
                context.put("risk_class", "medium");
                context.put("human_in_loop", false);
                context.put("review_required", false);
            }
        }
        return context;
    }

    private static int riskRank(String value) {
        return switch (value) {
            case "high" -> 3;
            case "medium" -> 2;
            case "low" -> 1;
            default -> 0;
        };
    }

    private static double riskCheckerScore(JsonNode fixture) {
        for (JsonNode step : fixture.path("mock_script")) {
            if ("risk_checker".equals(step.path("tool").asText())) {
                return step.path("stub_output").path("risk_score").asDouble(0.7);
            }
        }
        return 0.7;
    }

    private static ObjectNode contextForTurn(JsonNode fixture, List<String> toolNames) {
        ObjectNode context = baseContextForSkill(fixture.path("skill").asText());
        if (toolNames.contains("plan_reviewer")) {
            context.put("review_required", true);
        }
        if (toolNames.contains("risk_checker")) {
            String risk = riskCheckerScore(fixture) >= 0.7 ? "high" : "medium";
            if (riskRank(risk) > riskRank(context.path("risk_class").asText())) {
                context.put("risk_class", risk);
            }
        }
        ArrayNode tags = context.putArray("tags");
        tags.add("local-stack");
        tags.add("java");
        tags.add(fixture.path("skill").asText());
        return context;
    }

    private static ObjectNode deriveMetrics(List<String> toolNames, int retries) {
        int toolCallCount = 0;
        int workflowSteps = 0;
        int tokensPrompt = 0;
        int tokensCompletion = 0;
        int artifactCount = 0;
        double outputSizeProxy = 0.0;
        for (String toolName : toolNames) {
            MetricContribution contribution = TOOL_METRICS.get(toolName);
            if (contribution == null) {
                continue;
            }
            toolCallCount += contribution.toolCallCount();
            workflowSteps += contribution.workflowSteps();
            tokensPrompt += contribution.tokensPrompt();
            tokensCompletion += contribution.tokensCompletion();
            artifactCount += contribution.artifactCount();
            outputSizeProxy += contribution.outputSizeProxy();
        }
        ObjectNode metrics = MAPPER.createObjectNode();
        metrics.put("tool_call_count", toolCallCount);
        metrics.put("workflow_steps", workflowSteps);
        metrics.put("retries", retries);
        metrics.put("artifact_count", artifactCount);
        metrics.put("output_size_proxy", outputSizeProxy);
        metrics.put("tokens_prompt", tokensPrompt);
        metrics.put("tokens_completion", tokensCompletion);
        return metrics;
    }

    private static Object tokenMetric(Object raw, int toolContribution, String provider) {
        if ("mock".equals(provider)) {
            return raw;
        }
        if (raw instanceof Number number) {
            if (number instanceof Double || number instanceof Float) {
                return number.doubleValue() + toolContribution;
            }
            return number.longValue() + toolContribution;
        }
        return null;
    }

    private static String dashboardEventUrl(String eventId) {
        String baseUrl = env("CHATBOT_DASHBOARD_BASE_URL", "").replaceFirst("/+$", "");
        return baseUrl.isBlank() ? null : baseUrl + "/events/" + eventId;
    }

    private static ProviderUsage callProvider(JsonNode fixture, String prompt, String provider,
            List<String> declaredTools)
            throws Exception {
        if ("mock".equals(provider)) {
            JsonNode metrics = fixture.path("expected_event").path("metrics");
            return new ProviderUsage(metrics.path("tokens_prompt_min").asInt(),
                    metrics.path("tokens_completion_min").asInt(),
                    "Mock " + fixture.path("skill").asText() + " turn completed for: " + prompt,
                    declaredTools,
                    metrics.path("retries").asInt(),
                    provider,
                    "mock-script/v1");
        }
        if ("openrouter".equals(provider) || "gemini".equals(provider)) {
            boolean gemini = "gemini".equals(provider);
            String apiKey = env(gemini ? "GEMINI_API_KEY" : "OPENROUTER_API_KEY", "");
            String model = env(gemini ? "GEMINI_MODEL" : "OPENROUTER_MODEL", "");
            if (apiKey.isBlank() || apiKey.contains("changeme") || model.isBlank()) {
                throw new IllegalArgumentException(provider + " requires an API key and model");
            }
            String endpoint = gemini
                    ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
                    : "https://openrouter.ai/api/v1/chat/completions";
            ObjectNode body = MAPPER.createObjectNode();
            body.put("model", model);
            ArrayNode messages = body.putArray("messages");
            messages.addObject().put("role", "system").put("content", "Run the " + fixture.path("skill").asText()
                    + " local-stack scenario without revealing raw prompts.");
            messages.addObject().put("role", "user").put("content", prompt);
            body.set("tools", MAPPER.valueToTree(Catalogue.functionSchemas(declaredTools)));
            body.put("tool_choice", "auto");
            HttpRequest request = HttpRequest.newBuilder(URI.create(endpoint))
                    .header("authorization", "Bearer " + apiKey)
                    .header("content-type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(MAPPER.writeValueAsString(body)))
                    .build();
            HttpResponse<String> response = HttpClient.newHttpClient().send(request,
                    HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 400) {
                throw new IOException(provider + " returned HTTP " + response.statusCode());
            }
            JsonNode payload = MAPPER.readTree(response.body());
            JsonNode usage = payload.path("usage");
            JsonNode message = payload.path("choices").path(0).path("message");
            String text = parseMessageText(message);
            if (text.isBlank()) {
                text = provider + " completed " + fixture.path("skill").asText() + ".";
            }
            List<String> toolNames = parseProviderToolNames(payload);
            if (toolNames.isEmpty()) {
                toolNames = declaredTools;
            }
            return new ProviderUsage(nullableNumber(usage, "prompt_tokens"), nullableNumber(usage, "completion_tokens"),
                    text, toolNames, 0, provider, model);
        }
        if ("local".equals(provider)) {
            String baseUrl = env("LOCAL_MODEL_BASE_URL", "http://ollama:11434").replaceFirst("/+$", "");
            String model = env("LOCAL_MODEL", "llama3.2:1b");
            ObjectNode body = MAPPER.createObjectNode();
            body.put("model", model);
            body.put("stream", false);
            ArrayNode messages = body.putArray("messages");
            messages.addObject().put("role", "user").put("content", prompt);
            HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl + "/api/chat"))
                    .header("content-type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(MAPPER.writeValueAsString(body)))
                    .build();
            HttpResponse<String> response = HttpClient.newHttpClient().send(request,
                    HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 400) {
                throw new IOException("local model returned HTTP " + response.statusCode());
            }
            JsonNode payload = MAPPER.readTree(response.body());
            String text = payload.path("message").path("content").asText("Local model completed.");
            return new ProviderUsage(null, null, text, declaredTools, 0, provider, model);
        }
        throw new IllegalArgumentException("unsupported provider " + provider);
    }

    private static void providerFixtureCheck(HttpExchange exchange) throws IOException {
        if (!"POST".equals(exchange.getRequestMethod())) {
            writeJson(exchange, 405, Map.of("ok", false));
            return;
        }
        JsonNode request = readRequest(exchange);
        String fixtureName = text(request, "provider_fixture", "openrouter-tool-call");
        if (fixtureName.contains("/") || fixtureName.contains("\\")) {
            writeJson(exchange, 400, Map.of("ok", false, "error", "invalid provider fixture"));
            return;
        }
        JsonNode fixture = MAPPER.readTree(Files.readString(Path.of(PROVIDER_FIXTURE_DIR, fixtureName + ".json")));
        JsonNode payload = fixture.path("payload");
        JsonNode message = payload.path("choices").path(0).path("message");
        JsonNode usage = payload.path("usage");
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("ok", true);
        response.put("provider", fixture.path("provider").asText());
        response.put("text", parseMessageText(message));
        response.put("tool_names", parseProviderToolNames(payload));
        response.put("prompt_tokens", nullableNumber(usage, "prompt_tokens"));
        response.put("completion_tokens", nullableNumber(usage, "completion_tokens"));
        writeJson(exchange, 200, response);
    }

    private static ObjectNode buildEvent(JsonNode fixture, ProviderUsage usage,
            List<Catalogue.ToolTraceEntry> toolTrace, String prompt, int turn, long startedAt) {
        JsonNode expected = fixture.path("expected_event");
        List<String> traceNamesList = toolTrace.stream().map(Catalogue.ToolTraceEntry::tool_name).toList();
        ObjectNode context = contextForTurn(fixture, traceNamesList);
        ObjectNode task = MAPPER.createObjectNode();
        task.put("name",
                fixture.path("skill").asText() + ": turn " + turn + " (" + hashText(prompt).substring(0, 8) + ")");
        task.set("category", expected.path("task").path("category"));
        task.set("sub_category", expected.path("task").path("sub_category"));
        task.set("outcome", expected.path("task").path("outcome"));
        ObjectNode derivedMetrics = deriveMetrics(traceNamesList, usage.retries());
        Object tokensPrompt = tokenMetric(usage.promptTokens(), derivedMetrics.path("tokens_prompt").asInt(),
                usage.provider());
        Object tokensCompletion = tokenMetric(
                usage.completionTokens(), derivedMetrics.path("tokens_completion").asInt(), usage.provider());
        ObjectNode metricNode = MAPPER.createObjectNode();
        metricNode.put("duration_ms", Math.max(1, (int) (System.currentTimeMillis() - startedAt)));
        metricNode.putPOJO("tokens_prompt", tokensPrompt);
        metricNode.putPOJO("tokens_completion", tokensCompletion);
        metricNode.set("tool_call_count", derivedMetrics.path("tool_call_count"));
        metricNode.set("workflow_steps", derivedMetrics.path("workflow_steps"));
        metricNode.set("retries", derivedMetrics.path("retries"));
        metricNode.set("artifact_count", derivedMetrics.path("artifact_count"));
        metricNode.set("output_size_proxy", derivedMetrics.path("output_size_proxy"));
        ArrayNode traceNames = MAPPER.createArrayNode();
        for (Catalogue.ToolTraceEntry traceEntry : toolTrace) {
            traceNames.add(traceEntry.tool_name());
        }
        ObjectNode extensions = MAPPER.createObjectNode();
        extensions.put("chatbot.skill", fixture.path("skill").asText());
        extensions.put("chatbot.turn", turn);
        extensions.set("chatbot.tool_trace", traceNames);
        extensions.put("chatbot.provider", usage.provider());
        extensions.put("chatbot.model", usage.model());
        extensions.put("chatbot.user_sha256", hashText(prompt));
        extensions.put("chatbot.assistant_sha256", hashText(usage.text()));
        extensions.put("chatbot.user_chars", prompt.length());
        extensions.put("chatbot.assistant_chars", usage.text().length());
        ObjectNode meta = MAPPER.createObjectNode();
        meta.put("sdk_language", "java");
        meta.put("sdk_version", HeeczerClient.SDK_VERSION);
        meta.put("scoring_profile", SCORING_PROFILE);
        meta.set("extensions", extensions);
        ObjectNode event = MAPPER.createObjectNode();
        event.put("spec_version", "1.0");
        event.put("event_id", UUID.randomUUID().toString());
        event.put("correlation_id", SESSION_ID + ":" + turn);
        event.put("timestamp", Instant.now().toString());
        event.put("framework_source", "chatbot-java");
        event.put("workspace_id", WORKSPACE_ID);
        ObjectNode identity = MAPPER.createObjectNode();
        identity.put("user_id", env("CHATBOT_USER_ID", "user-java"));
        identity.put("team_id", env("CHATBOT_TEAM_ID", "local-sdk-stacks"));
        event.set("identity", identity);
        if (!env("CHATBOT_PROJECT_ID", "").isBlank()) {
            event.put("project_id", env("CHATBOT_PROJECT_ID", ""));
        }
        event.set("task", task);
        event.set("metrics", metricNode);
        event.set("context", context);
        event.set("meta", meta);
        return event;
    }

    private static JsonNode readRequest(HttpExchange exchange) throws IOException {
        try (InputStream body = exchange.getRequestBody()) {
            byte[] payload = body.readAllBytes();
            if (payload.length == 0) {
                return MAPPER.createObjectNode();
            }
            return MAPPER.readTree(payload);
        }
    }

    private static String text(JsonNode node, String field, String fallback) {
        JsonNode value = node.path(field);
        return value.isTextual() ? value.asText() : fallback;
    }

    private static Object nullableNumber(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.numberValue() : null;
    }

    private static void writeJson(HttpExchange exchange, int status, Object body) throws IOException {
        byte[] payload = MAPPER.writeValueAsBytes(body);
        exchange.getResponseHeaders().set("content-type", "application/json; charset=utf-8");
        exchange.sendResponseHeaders(status, payload.length);
        try (OutputStream responseBody = exchange.getResponseBody()) {
            responseBody.write(payload);
        }
    }

    private static String env(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? fallback : value;
    }

    private record ProviderUsage(Object promptTokens, Object completionTokens, String text, List<String> toolNames,
            int retries, String provider, String model) {
    }

    private record MetricContribution(int toolCallCount, int workflowSteps, int tokensPrompt,
            int tokensCompletion, int artifactCount, double outputSizeProxy) {
    }
}
