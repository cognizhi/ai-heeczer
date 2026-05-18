package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"heeczer-test-go-chatbot/skills"
	"heeczer-test-go-chatbot/tools"

	heeczer "github.com/cognizhi/ai-heeczer/bindings/heeczer-go"
)

type chatRequest struct {
	Skill    string `json:"skill"`
	Prompt   string `json:"prompt"`
	Provider string `json:"provider"`
	Turn     int    `json:"turn"`
}

type providerFixtureRequest struct {
	ProviderFixture string `json:"provider_fixture"`
}

type providerUsage struct {
	PromptTokens     any    `json:"prompt_tokens"`
	CompletionTokens any    `json:"completion_tokens"`
	Text             string `json:"text"`
	ToolNames        []string
	Retries          int
	Provider         string
	Model            string
}

type metricContribution struct {
	ToolCallCount    int
	WorkflowSteps    int
	TokensPrompt     int
	TokensCompletion int
	ArtifactCount    int
	OutputSizeProxy  float64
}

var workspaceID = envDefault("CHATBOT_WORKSPACE_ID", "local-test-go")
var scoringProfile = envDefault("CHATBOT_SCORING_PROFILE", "default")
var heeczerClient = mustClient()
var uiTemplatePath = envDefault("CHATBOT_UI_TEMPLATE", "/fixtures/ui/chat.html")
var providerFixtureDir = envDefault("PROVIDER_FIXTURE_DIR", "/fixtures/providers")
var sessionID = envDefault("CHATBOT_SESSION_ID", uuidV4())
var toolMetrics = map[string]metricContribution{
	"web_search":      {ToolCallCount: 1, WorkflowSteps: 1, TokensPrompt: 500, TokensCompletion: 0, ArtifactCount: 0, OutputSizeProxy: 0.0},
	"code_executor":   {ToolCallCount: 1, WorkflowSteps: 1, TokensPrompt: 0, TokensCompletion: 0, ArtifactCount: 1, OutputSizeProxy: 0.5},
	"document_reader": {ToolCallCount: 1, WorkflowSteps: 1, TokensPrompt: 2000, TokensCompletion: 0, ArtifactCount: 0, OutputSizeProxy: 0.0},
	"data_analyst":    {ToolCallCount: 1, WorkflowSteps: 0, TokensPrompt: 0, TokensCompletion: 800, ArtifactCount: 1, OutputSizeProxy: 1.0},
	"plan_reviewer":   {ToolCallCount: 1, WorkflowSteps: 1, TokensPrompt: 0, TokensCompletion: 0, ArtifactCount: 0, OutputSizeProxy: 0.0},
	"risk_checker":    {ToolCallCount: 1, WorkflowSteps: 0, TokensPrompt: 0, TokensCompletion: 0, ArtifactCount: 0, OutputSizeProxy: 0.0},
	"summarizer":      {ToolCallCount: 1, WorkflowSteps: 0, TokensPrompt: 0, TokensCompletion: 0, ArtifactCount: 1, OutputSizeProxy: 0.8},
	"diff_generator":  {ToolCallCount: 1, WorkflowSteps: 0, TokensPrompt: 0, TokensCompletion: 0, ArtifactCount: 1, OutputSizeProxy: 0.3},
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", healthz)
	mux.HandleFunc("/", root)
	mux.HandleFunc("/chat", chat)
	mux.HandleFunc("/provider-fixture-check", providerFixtureCheck)
	port := envDefault("CHATBOT_PORT", "8000")
	log.Printf("heeczer Go chatbot listening on %s", port)
	log.Fatal(http.ListenAndServe("0.0.0.0:"+port, mux))
}

func mustClient() *heeczer.Client {
	client, clientErr := heeczer.New(envDefault("HEECZER_BASE_URL", "http://heeczer-ingest:8080"))
	if clientErr != nil {
		panic(clientErr)
	}
	return client
}

func healthz(responseWriter http.ResponseWriter, _ *http.Request) {
	writeJSON(responseWriter, http.StatusOK, map[string]bool{"ok": true})
}

func root(responseWriter http.ResponseWriter, _ *http.Request) {
	responseWriter.Header().Set("content-type", "text/html; charset=utf-8")
	_, _ = responseWriter.Write([]byte(renderUI("ai-heeczer Go stack", "go / nethttp")))
}

func chat(responseWriter http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		writeJSON(responseWriter, http.StatusMethodNotAllowed, map[string]any{"ok": false})
		return
	}
	var chatBody chatRequest
	if decodeErr := json.NewDecoder(request.Body).Decode(&chatBody); decodeErr != nil && decodeErr != io.EOF {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]any{"ok": false, "error": decodeErr.Error()})
		return
	}
	prompt := chatBody.Prompt
	if prompt == "" {
		prompt = "Summarize this local SDK stack."
	}
	fixture, fixtureErr := resolveFixture(chatBody.Skill, prompt)
	if fixtureErr != nil {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]any{"ok": false, "error": fixtureErr.Error()})
		return
	}
	provider := chatBody.Provider
	if provider == "" {
		provider = envDefault("LLM_PROVIDER", "mock")
	}
	turn := chatBody.Turn
	if turn < 1 {
		turn = 1
	}
	startedAt := time.Now()
	declaredTools := skills.ActiveTools(fixture)
	usage, providerErr := callProvider(fixture, prompt, provider, declaredTools)
	if providerErr != nil {
		writeJSON(responseWriter, http.StatusBadGateway, map[string]any{"ok": false, "error": providerErr.Error()})
		return
	}
	selectedTools := usage.ToolNames
	if len(selectedTools) == 0 {
		selectedTools = declaredTools
	}
	toolTrace := tools.TraceForTools(selectedTools)
	event := buildEvent(fixture, usage, toolTrace, prompt, turn, startedAt)
	submission, submitErr := heeczerClient.IngestEvent(context.Background(), workspaceID, event)
	if submitErr != nil {
		writeJSON(responseWriter, http.StatusBadGateway, map[string]any{"ok": false, "error": submitErr.Error()})
		return
	}
	var scoreResult map[string]any
	_ = json.Unmarshal([]byte(submission.Score.JSON()), &scoreResult)
	writeJSON(responseWriter, http.StatusOK, map[string]any{
		"ok":                  true,
		"skill":               fixture.Skill,
		"provider":            provider,
		"model":               usage.Model,
		"turn":                turn,
		"event_id":            submission.EventID,
		"reply":               usage.Text,
		"tool_trace":          toolTrace,
		"event":               event,
		"score_result":        scoreResult,
		"dashboard_event_url": dashboardEventURL(submission.EventID),
	})
}

func renderUI(title string, label string) string {
	payload, readErr := os.ReadFile(uiTemplatePath)
	if readErr != nil {
		return "<html><body><h1>" + title + "</h1></body></html>"
	}
	page := strings.ReplaceAll(string(payload), "__STACK_TITLE__", title)
	return strings.ReplaceAll(page, "__STACK_LABEL__", label)
}

func hashText(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func inferSkill(prompt string) string {
	lower := strings.ToLower(prompt)
	if containsAny(lower, []string{"failing ci", "ci job", "pipeline", "workflow failure", "build failure"}) {
		return "ci_triage"
	}
	if containsAny(lower, []string{"root cause", "production incident", "prod incident", "outage", "incident"}) {
		return "rca"
	}
	if containsAny(lower, []string{"compliance", "policy decision", "regulatory", "audit finding"}) {
		return "compliance"
	}
	if containsAny(lower, []string{"architecture plan", "architecture review", "system design", "design review"}) {
		return "architecture"
	}
	if containsAny(lower, []string{"summarize", "summary", "design doc", "document"}) {
		return "doc_summary"
	}
	if containsAny(lower, []string{"api client", "code", "patch", "diff", "implementation", "generate"}) {
		return "code_gen"
	}
	return "doc_summary"
}

func containsAny(input string, needles []string) bool {
	for _, needle := range needles {
		if strings.Contains(input, needle) {
			return true
		}
	}
	return false
}

func resolveFixture(requestedSkill string, prompt string) (*skills.Fixture, error) {
	if requestedSkill == "" || requestedSkill == "auto" {
		return skills.Load(inferSkill(prompt))
	}
	return skills.Load(requestedSkill)
}

func parseMessageText(message map[string]any) string {
	content, ok := message["content"]
	if !ok {
		return ""
	}
	if text, ok := content.(string); ok && strings.TrimSpace(text) != "" {
		return text
	}
	parts, ok := content.([]any)
	if !ok {
		return ""
	}
	textParts := make([]string, 0, len(parts))
	for _, part := range parts {
		switch value := part.(type) {
		case string:
			if strings.TrimSpace(value) != "" {
				textParts = append(textParts, value)
			}
		case map[string]any:
			if text, ok := value["text"].(string); ok && strings.TrimSpace(text) != "" {
				textParts = append(textParts, text)
			} else if text, ok := value["content"].(string); ok && strings.TrimSpace(text) != "" {
				textParts = append(textParts, text)
			}
		}
	}
	return strings.TrimSpace(strings.Join(textParts, "\n"))
}

func parseProviderToolNames(payload map[string]any) []string {
	names := []string{}
	appendName := func(name string) {
		if _, ok := toolMetrics[name]; !ok {
			return
		}
		names = append(names, name)
	}
	choices, _ := payload["choices"].([]any)
	if len(choices) > 0 {
		choice, _ := choices[0].(map[string]any)
		message, _ := choice["message"].(map[string]any)
		toolCalls, _ := message["tool_calls"].([]any)
		for _, entry := range toolCalls {
			call, _ := entry.(map[string]any)
			function, _ := call["function"].(map[string]any)
			if name, ok := function["name"].(string); ok {
				appendName(name)
			}
		}
	}
	outputs, _ := payload["output"].([]any)
	for _, entry := range outputs {
		item, _ := entry.(map[string]any)
		if name, ok := item["name"].(string); ok {
			appendName(name)
			continue
		}
		if function, ok := item["function"].(map[string]any); ok {
			if name, ok := function["name"].(string); ok {
				appendName(name)
				continue
			}
		}
		if call, ok := item["call"].(map[string]any); ok {
			if name, ok := call["name"].(string); ok {
				appendName(name)
			}
		}
	}
	return names
}

func baseContextForSkill(skill string) map[string]any {
	switch skill {
	case "code_gen":
		return map[string]any{"risk_class": "medium", "human_in_loop": false, "review_required": false}
	case "rca":
		return map[string]any{"risk_class": "high", "human_in_loop": true, "review_required": true}
	case "doc_summary":
		return map[string]any{"risk_class": "medium", "human_in_loop": true, "review_required": true}
	case "compliance":
		return map[string]any{"risk_class": "high", "human_in_loop": true, "review_required": true, "temperature": 0.0}
	case "ci_triage":
		return map[string]any{"risk_class": "low", "human_in_loop": false, "review_required": false}
	case "architecture":
		return map[string]any{"risk_class": "medium", "human_in_loop": false, "review_required": true}
	default:
		return map[string]any{"risk_class": "medium", "human_in_loop": false, "review_required": false}
	}
}

func riskRank(value any) int {
	switch value {
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

func riskCheckerScore(fixture *skills.Fixture) float64 {
	for _, step := range fixture.MockScript {
		if step.Tool == "risk_checker" {
			if score, ok := step.StubOutput["risk_score"].(float64); ok {
				return score
			}
		}
	}
	return 0.7
}

func contextForTurn(fixture *skills.Fixture, toolNames []string) map[string]any {
	contextBlock := baseContextForSkill(fixture.Skill)
	for _, toolName := range toolNames {
		if toolName == "plan_reviewer" {
			contextBlock["review_required"] = true
		}
		if toolName == "risk_checker" {
			risk := "medium"
			if riskCheckerScore(fixture) >= 0.7 {
				risk = "high"
			}
			if riskRank(risk) > riskRank(contextBlock["risk_class"]) {
				contextBlock["risk_class"] = risk
			}
		}
	}
	contextBlock["tags"] = []string{"local-stack", "go", fixture.Skill}
	return contextBlock
}

func deriveMetrics(toolNames []string, retries int) map[string]any {
	metrics := map[string]any{
		"tool_call_count":   0,
		"workflow_steps":    0,
		"retries":           retries,
		"artifact_count":    0,
		"output_size_proxy": 0.0,
		"tokens_prompt":     0,
		"tokens_completion": 0,
	}
	for _, toolName := range toolNames {
		contribution := toolMetrics[toolName]
		metrics["tool_call_count"] = metrics["tool_call_count"].(int) + contribution.ToolCallCount
		metrics["workflow_steps"] = metrics["workflow_steps"].(int) + contribution.WorkflowSteps
		metrics["artifact_count"] = metrics["artifact_count"].(int) + contribution.ArtifactCount
		metrics["output_size_proxy"] = metrics["output_size_proxy"].(float64) + contribution.OutputSizeProxy
		metrics["tokens_prompt"] = metrics["tokens_prompt"].(int) + contribution.TokensPrompt
		metrics["tokens_completion"] = metrics["tokens_completion"].(int) + contribution.TokensCompletion
	}
	return metrics
}

func tokenMetric(raw any, toolContribution int, provider string) any {
	if provider == "mock" {
		return raw
	}
	switch value := raw.(type) {
	case nil:
		return nil
	case int:
		return value + toolContribution
	case int64:
		return value + int64(toolContribution)
	case float64:
		return value + float64(toolContribution)
	case json.Number:
		if number, err := value.Int64(); err == nil {
			return number + int64(toolContribution)
		}
		if number, err := value.Float64(); err == nil {
			return number + float64(toolContribution)
		}
	}
	return nil
}

func dashboardEventURL(eventID string) any {
	baseURL := strings.TrimRight(os.Getenv("CHATBOT_DASHBOARD_BASE_URL"), "/")
	if baseURL == "" {
		return nil
	}
	return baseURL + "/events/" + eventID
}

func callProvider(fixture *skills.Fixture, prompt string, provider string, declaredTools []string) (*providerUsage, error) {
	if provider == "mock" {
		return &providerUsage{
			PromptTokens:     int(fixture.ExpectedEvent.Metrics["tokens_prompt_min"]),
			CompletionTokens: int(fixture.ExpectedEvent.Metrics["tokens_completion_min"]),
			Text:             "Mock " + fixture.Skill + " turn completed for: " + prompt,
			ToolNames:        declaredTools,
			Retries:          int(fixture.ExpectedEvent.Metrics["retries"]),
			Provider:         provider,
			Model:            "mock-script/v1",
		}, nil
	}
	if provider == "openrouter" || provider == "gemini" {
		isGemini := provider == "gemini"
		apiKeyName := "OPENROUTER_API_KEY"
		modelName := "OPENROUTER_MODEL"
		endpoint := "https://openrouter.ai/api/v1/chat/completions"
		if isGemini {
			apiKeyName = "GEMINI_API_KEY"
			modelName = "GEMINI_MODEL"
			endpoint = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
		}
		apiKey := os.Getenv(apiKeyName)
		model := os.Getenv(modelName)
		if apiKey == "" || strings.Contains(apiKey, "changeme") || model == "" {
			return nil, fmt.Errorf("%s requires an API key and model", provider)
		}
		requestBody := map[string]any{
			"model": model,
			"messages": []map[string]string{
				{"role": "system", "content": "Run the " + fixture.Skill + " local-stack scenario without revealing raw prompts."},
				{"role": "user", "content": prompt},
			},
			"tools":       tools.FunctionSchemas(declaredTools),
			"tool_choice": "auto",
		}
		payload, _ := json.Marshal(requestBody)
		httpRequest, requestErr := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(payload))
		if requestErr != nil {
			return nil, requestErr
		}
		httpRequest.Header.Set("authorization", "Bearer "+apiKey)
		httpRequest.Header.Set("content-type", "application/json")
		response, responseErr := http.DefaultClient.Do(httpRequest)
		if responseErr != nil {
			return nil, responseErr
		}
		defer response.Body.Close()
		if response.StatusCode >= 400 {
			return nil, fmt.Errorf("%s returned HTTP %d", provider, response.StatusCode)
		}
		var completion map[string]any
		if decodeErr := json.NewDecoder(response.Body).Decode(&completion); decodeErr != nil {
			return nil, decodeErr
		}
		usage, _ := completion["usage"].(map[string]any)
		choices, _ := completion["choices"].([]any)
		messageText := ""
		if len(choices) > 0 {
			if choice, ok := choices[0].(map[string]any); ok {
				if message, ok := choice["message"].(map[string]any); ok {
					messageText = parseMessageText(message)
				}
			}
		}
		toolNames := parseProviderToolNames(completion)
		if len(toolNames) == 0 {
			toolNames = declaredTools
		}
		if strings.TrimSpace(messageText) == "" {
			messageText = provider + " completed " + fixture.Skill + "."
		}
		return &providerUsage{PromptTokens: usage["prompt_tokens"], CompletionTokens: usage["completion_tokens"], Text: messageText, ToolNames: toolNames, Retries: 0, Provider: provider, Model: model}, nil
	}
	if provider == "local" {
		baseURL := strings.TrimRight(envDefault("LOCAL_MODEL_BASE_URL", "http://ollama:11434"), "/")
		model := envDefault("LOCAL_MODEL", "llama3.2:1b")
		requestBody := map[string]any{
			"model":  model,
			"stream": false,
			"messages": []map[string]string{
				{"role": "user", "content": prompt},
			},
		}
		payload, _ := json.Marshal(requestBody)
		response, responseErr := http.Post(baseURL+"/api/chat", "application/json", bytes.NewReader(payload))
		if responseErr != nil {
			return nil, responseErr
		}
		defer response.Body.Close()
		if response.StatusCode >= 400 {
			return nil, fmt.Errorf("local model returned HTTP %d", response.StatusCode)
		}
		var completion map[string]any
		if decodeErr := json.NewDecoder(response.Body).Decode(&completion); decodeErr != nil {
			return nil, decodeErr
		}
		message, _ := completion["message"].(map[string]any)
		text, _ := message["content"].(string)
		if text == "" {
			text = "Local model completed."
		}
		return &providerUsage{PromptTokens: nil, CompletionTokens: nil, Text: text, ToolNames: declaredTools, Retries: 0, Provider: provider, Model: model}, nil
	}
	return nil, fmt.Errorf("unsupported provider %s", provider)
}

func providerFixtureCheck(responseWriter http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		writeJSON(responseWriter, http.StatusMethodNotAllowed, map[string]any{"ok": false})
		return
	}
	var body providerFixtureRequest
	if decodeErr := json.NewDecoder(request.Body).Decode(&body); decodeErr != nil && decodeErr != io.EOF {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]any{"ok": false, "error": decodeErr.Error()})
		return
	}
	if body.ProviderFixture == "" {
		body.ProviderFixture = "openrouter-tool-call"
	}
	if strings.ContainsAny(body.ProviderFixture, `/\\`) {
		writeJSON(responseWriter, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid provider fixture"})
		return
	}
	payload, readErr := os.ReadFile(providerFixtureDir + "/" + body.ProviderFixture + ".json")
	if readErr != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]any{"ok": false, "error": readErr.Error()})
		return
	}
	var fixture map[string]any
	if jsonErr := json.Unmarshal(payload, &fixture); jsonErr != nil {
		writeJSON(responseWriter, http.StatusInternalServerError, map[string]any{"ok": false, "error": jsonErr.Error()})
		return
	}
	providerPayload, _ := fixture["payload"].(map[string]any)
	usage, _ := providerPayload["usage"].(map[string]any)
	message := map[string]any{}
	choices, _ := providerPayload["choices"].([]any)
	if len(choices) > 0 {
		choice, _ := choices[0].(map[string]any)
		message, _ = choice["message"].(map[string]any)
	}
	writeJSON(responseWriter, http.StatusOK, map[string]any{
		"ok":                true,
		"provider":          fixture["provider"],
		"text":              parseMessageText(message),
		"tool_names":        parseProviderToolNames(providerPayload),
		"prompt_tokens":     usage["prompt_tokens"],
		"completion_tokens": usage["completion_tokens"],
	})
}

func buildEvent(fixture *skills.Fixture, usage *providerUsage, toolTrace []tools.ToolTraceEntry, prompt string, turn int, startedAt time.Time) map[string]any {
	metrics := deriveMetrics(traceNames(toolTrace), usage.Retries)
	tokensPrompt := tokenMetric(usage.PromptTokens, metrics["tokens_prompt"].(int), usage.Provider)
	tokensCompletion := tokenMetric(usage.CompletionTokens, metrics["tokens_completion"].(int), usage.Provider)
	traceNames := make([]string, 0, len(toolTrace))
	for _, traceEntry := range toolTrace {
		traceNames = append(traceNames, traceEntry.ToolName)
	}
	contextBlock := contextForTurn(fixture, traceNames)
	event := map[string]any{
		"spec_version":     "1.0",
		"event_id":         uuidV4(),
		"correlation_id":   fmt.Sprintf("%s:%d", sessionID, turn),
		"timestamp":        time.Now().UTC().Format(time.RFC3339),
		"framework_source": "chatbot-go",
		"workspace_id":     workspaceID,
		"identity": map[string]any{
			"user_id": envDefault("CHATBOT_USER_ID", "user-go"),
			"team_id": envDefault("CHATBOT_TEAM_ID", "local-sdk-stacks"),
		},
		"task": map[string]any{
			"name":         fmt.Sprintf("%s: turn %d (%s)", fixture.Skill, turn, hashText(prompt)[0:8]),
			"category":     fixture.ExpectedEvent.Task["category"],
			"sub_category": fixture.ExpectedEvent.Task["sub_category"],
			"outcome":      fixture.ExpectedEvent.Task["outcome"],
		},
		"metrics": map[string]any{
			"duration_ms":       max(1, int(time.Since(startedAt).Milliseconds())),
			"tokens_prompt":     tokensPrompt,
			"tokens_completion": tokensCompletion,
			"tool_call_count":   metrics["tool_call_count"],
			"workflow_steps":    metrics["workflow_steps"],
			"retries":           metrics["retries"],
			"artifact_count":    metrics["artifact_count"],
			"output_size_proxy": metrics["output_size_proxy"],
		},
		"context": contextBlock,
		"meta": map[string]any{
			"sdk_language":    "go",
			"sdk_version":     heeczer.Version,
			"scoring_profile": scoringProfile,
			"extensions": map[string]any{
				"chatbot.skill":            fixture.Skill,
				"chatbot.turn":             turn,
				"chatbot.tool_trace":       traceNames,
				"chatbot.provider":         usage.Provider,
				"chatbot.model":            usage.Model,
				"chatbot.user_sha256":      hashText(prompt),
				"chatbot.assistant_sha256": hashText(usage.Text),
				"chatbot.user_chars":       len(prompt),
				"chatbot.assistant_chars":  len(usage.Text),
			},
		},
	}
	if projectID := os.Getenv("CHATBOT_PROJECT_ID"); projectID != "" {
		event["project_id"] = projectID
	}
	return event
}

func traceNames(trace []tools.ToolTraceEntry) []string {
	names := make([]string, 0, len(trace))
	for _, entry := range trace {
		names = append(names, entry.ToolName)
	}
	return names
}

func writeJSON(responseWriter http.ResponseWriter, statusCode int, body any) {
	payload, _ := json.Marshal(body)
	responseWriter.Header().Set("content-type", "application/json; charset=utf-8")
	responseWriter.WriteHeader(statusCode)
	_, _ = responseWriter.Write(payload)
}

func envDefault(name string, fallback string) string {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	return value
}

func uuidV4() string {
	randomBytes := make([]byte, 16)
	_, _ = rand.Read(randomBytes)
	randomBytes[6] = (randomBytes[6] & 0x0f) | 0x40
	randomBytes[8] = (randomBytes[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(randomBytes)
	return encoded[0:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:32]
}

func max(left int, right int) int {
	if left > right {
		return left
	}
	return right
}
