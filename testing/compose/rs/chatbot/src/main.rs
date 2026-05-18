mod skills;
mod tools;

use axum::{
    extract::State,
    response::Html,
    routing::{get, post},
    Json, Router,
};
use heeczer::http::Client as HeeczerHttpClient;
use heeczer_core::Event;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

use skills::catalogue::{active_tools, load_skill, SkillFixture};
use tools::catalogue::{contribution, function_schemas, trace_for_tools, ToolTraceEntry};

#[derive(Clone)]
struct AppState {
    client: HeeczerHttpClient,
    workspace_id: String,
    scoring_profile: String,
    session_id: String,
}

#[derive(Debug, Deserialize)]
struct ChatRequest {
    skill: Option<String>,
    prompt: Option<String>,
    provider: Option<String>,
    turn: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct ProviderFixtureRequest {
    provider_fixture: Option<String>,
}

#[derive(Debug)]
struct ProviderUsage {
    prompt_tokens: Value,
    completion_tokens: Value,
    text: String,
    tool_names: Vec<String>,
    retries: u64,
    provider: String,
    model: Option<String>,
}

#[derive(Debug, Serialize)]
struct ErrorResponse {
    ok: bool,
    error: String,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let port = std::env::var("CHATBOT_PORT").unwrap_or_else(|_| "8000".to_owned());
    let state = Arc::new(AppState {
        client: HeeczerHttpClient::new(
            std::env::var("HEECZER_BASE_URL")
                .unwrap_or_else(|_| "http://heeczer-ingest:8080".to_owned()),
            "",
        ),
        workspace_id: std::env::var("CHATBOT_WORKSPACE_ID")
            .unwrap_or_else(|_| "local-test-rs".to_owned()),
        scoring_profile: std::env::var("CHATBOT_SCORING_PROFILE")
            .unwrap_or_else(|_| "default".to_owned()),
        session_id: std::env::var("CHATBOT_SESSION_ID")
            .unwrap_or_else(|_| Uuid::new_v4().to_string()),
    });
    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/", get(root))
        .route("/chat", post(chat))
        .route("/provider-fixture-check", post(provider_fixture_check))
        .with_state(state);
    let address: SocketAddr = format!("0.0.0.0:{port}").parse()?;
    println!("heeczer Rust chatbot listening on {address}");
    let listener = tokio::net::TcpListener::bind(address).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true }))
}

async fn root() -> Html<String> {
    Html(render_ui("ai-heeczer Rust stack", "rust / axum"))
}

async fn chat(
    State(state): State<Arc<AppState>>,
    Json(request): Json<ChatRequest>,
) -> Result<Json<Value>, Json<ErrorResponse>> {
    let started_at = Instant::now();
    let provider = request
        .provider
        .as_deref()
        .map(str::to_owned)
        .or_else(|| std::env::var("LLM_PROVIDER").ok())
        .unwrap_or_else(|| "mock".to_owned());
    let prompt = request
        .prompt
        .as_deref()
        .unwrap_or("Summarize this local SDK stack.");
    let turn = request.turn.unwrap_or(1).max(1);
    let fixture = resolve_fixture(request.skill.as_deref(), prompt).map_err(internal_error)?;
    let declared_tools = active_tools(&fixture);
    let usage = call_provider(&fixture, prompt, &provider, &declared_tools)
        .await
        .map_err(internal_error)?;
    let selected_tools = if usage.tool_names.is_empty() {
        declared_tools.clone()
    } else {
        usage.tool_names.clone()
    };
    let tool_trace = trace_for_tools(&selected_tools);
    let event_value = build_event(
        &state,
        &fixture,
        &usage,
        &tool_trace,
        prompt,
        turn,
        started_at,
    );
    let event: Event = serde_json::from_value(event_value.clone()).map_err(internal_error)?;
    let score_result = state
        .client
        .score_event(&state.workspace_id, &event)
        .await
        .map_err(internal_error)?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "skill": fixture.skill,
        "event_id": event.event_id,
        "reply": usage.text,
        "provider": provider,
        "model": usage.model,
        "turn": turn,
        "tool_trace": tool_trace,
        "event": event_value,
        "score_result": score_result,
        "dashboard_event_url": dashboard_event_url(&event.event_id),
    })))
}

fn render_ui(title: &str, label: &str) -> String {
    let template_path = std::env::var("CHATBOT_UI_TEMPLATE")
        .unwrap_or_else(|_| "/fixtures/ui/chat.html".to_owned());
    fs::read_to_string(template_path)
        .map(|body| {
            body.replace("__STACK_TITLE__", title)
                .replace("__STACK_LABEL__", label)
        })
        .unwrap_or_else(|_| format!("<html><body><h1>{title}</h1></body></html>"))
}

fn hash_text(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn infer_skill(prompt: &str) -> &'static str {
    let lower = prompt.to_lowercase();
    if contains_any(
        &lower,
        &[
            "failing ci",
            "ci job",
            "pipeline",
            "workflow failure",
            "build failure",
        ],
    ) {
        return "ci_triage";
    }
    if contains_any(
        &lower,
        &[
            "root cause",
            "production incident",
            "prod incident",
            "outage",
            "incident",
        ],
    ) {
        return "rca";
    }
    if contains_any(
        &lower,
        &[
            "compliance",
            "policy decision",
            "regulatory",
            "audit finding",
        ],
    ) {
        return "compliance";
    }
    if contains_any(
        &lower,
        &[
            "architecture plan",
            "architecture review",
            "system design",
            "design review",
        ],
    ) {
        return "architecture";
    }
    if contains_any(&lower, &["summarize", "summary", "design doc", "document"]) {
        return "doc_summary";
    }
    if contains_any(
        &lower,
        &[
            "api client",
            "code",
            "patch",
            "diff",
            "implementation",
            "generate",
        ],
    ) {
        return "code_gen";
    }
    "doc_summary"
}

fn contains_any(input: &str, tokens: &[&str]) -> bool {
    tokens.iter().any(|token| input.contains(token))
}

fn resolve_fixture(requested_skill: Option<&str>, prompt: &str) -> anyhow::Result<SkillFixture> {
    match requested_skill.map(str::trim) {
        None | Some("") | Some("auto") => load_skill(Some(infer_skill(prompt))),
        Some(skill) => load_skill(Some(skill)),
    }
}

fn parse_message_text(message: &Value) -> Option<String> {
    if let Some(text) = message.get("content").and_then(Value::as_str) {
        if !text.trim().is_empty() {
            return Some(text.to_owned());
        }
    }
    let parts = message.get("content")?.as_array()?;
    let text = parts
        .iter()
        .filter_map(|part| {
            part.as_str()
                .map(str::to_owned)
                .or_else(|| part.get("text").and_then(Value::as_str).map(str::to_owned))
                .or_else(|| {
                    part.get("content")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                })
        })
        .collect::<Vec<_>>()
        .join("\n");
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

fn parse_provider_tool_names(payload: &Value) -> Vec<String> {
    let mut names = Vec::new();
    for name in payload["choices"][0]["message"]["tool_calls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tool_call| tool_call["function"]["name"].as_str())
    {
        if contribution(name).tool_call_count > 0 {
            names.push(name.to_owned());
        }
    }
    for item in payload["output"].as_array().into_iter().flatten() {
        let candidate = item
            .get("name")
            .and_then(Value::as_str)
            .or_else(|| {
                item.get("function")
                    .and_then(|value| value.get("name"))
                    .and_then(Value::as_str)
            })
            .or_else(|| {
                item.get("call")
                    .and_then(|value| value.get("name"))
                    .and_then(Value::as_str)
            });
        if let Some(name) = candidate {
            if contribution(name).tool_call_count > 0 {
                names.push(name.to_owned());
            }
        }
    }
    names
}

fn base_context_for_skill(skill: &str) -> Value {
    match skill {
        "rca" => {
            serde_json::json!({"risk_class": "high", "human_in_loop": true, "review_required": true})
        }
        "doc_summary" => {
            serde_json::json!({"risk_class": "medium", "human_in_loop": true, "review_required": true})
        }
        "compliance" => {
            serde_json::json!({"risk_class": "high", "human_in_loop": true, "review_required": true, "temperature": 0.0})
        }
        "ci_triage" => {
            serde_json::json!({"risk_class": "low", "human_in_loop": false, "review_required": false})
        }
        "architecture" => {
            serde_json::json!({"risk_class": "medium", "human_in_loop": false, "review_required": true})
        }
        _ => {
            serde_json::json!({"risk_class": "medium", "human_in_loop": false, "review_required": false})
        }
    }
}

fn risk_rank(value: Option<&Value>) -> u8 {
    match value.and_then(Value::as_str) {
        Some("high") => 3,
        Some("medium") => 2,
        Some("low") => 1,
        _ => 0,
    }
}

fn risk_checker_score(fixture: &SkillFixture) -> f64 {
    fixture
        .mock_script
        .iter()
        .find(|step| step.tool == "risk_checker")
        .and_then(|step| step.stub_output.get("risk_score"))
        .and_then(Value::as_f64)
        .unwrap_or(0.7)
}

fn context_for_turn(fixture: &SkillFixture, tool_names: &[String]) -> Value {
    let mut context = base_context_for_skill(&fixture.skill);
    let current_rank = risk_rank(context.get("risk_class"));
    let object = context.as_object_mut().expect("base context is an object");
    if tool_names
        .iter()
        .any(|tool_name| tool_name == "plan_reviewer")
    {
        object.insert("review_required".to_owned(), Value::Bool(true));
    }
    if tool_names
        .iter()
        .any(|tool_name| tool_name == "risk_checker")
    {
        let risk = if risk_checker_score(fixture) >= 0.7 {
            "high"
        } else {
            "medium"
        };
        let risk_value = Value::String(risk.to_owned());
        if risk_rank(Some(&risk_value)) > current_rank {
            object.insert("risk_class".to_owned(), risk_value);
        }
    }
    object.insert(
        "tags".to_owned(),
        serde_json::json!(["local-stack", "rs", fixture.skill]),
    );
    context
}

fn derive_metrics(tool_names: &[String], retries: u64) -> Value {
    let mut tool_call_count = 0_u64;
    let mut workflow_steps = 0_u64;
    let mut tokens_prompt = 0_u64;
    let mut tokens_completion = 0_u64;
    let mut artifact_count = 0_u64;
    let mut output_size_proxy = 0.0_f64;
    for tool_name in tool_names {
        let item = contribution(tool_name);
        tool_call_count += item.tool_call_count;
        workflow_steps += item.workflow_steps;
        tokens_prompt += item.tokens_prompt;
        tokens_completion += item.tokens_completion;
        artifact_count += item.artifact_count;
        output_size_proxy += item.output_size_proxy;
    }
    serde_json::json!({
        "tool_call_count": tool_call_count,
        "workflow_steps": workflow_steps,
        "retries": retries,
        "artifact_count": artifact_count,
        "output_size_proxy": output_size_proxy,
        "tokens_prompt": tokens_prompt,
        "tokens_completion": tokens_completion,
    })
}

fn token_metric(raw: &Value, tool_contribution: u64, provider: &str) -> Value {
    if provider == "mock" {
        return raw.clone();
    }
    if let Some(value) = raw.as_u64() {
        return Value::from(value + tool_contribution);
    }
    if let Some(value) = raw.as_i64() {
        return Value::from(value + tool_contribution as i64);
    }
    if let Some(value) = raw.as_f64() {
        return serde_json::Number::from_f64(value + tool_contribution as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null);
    }
    Value::Null
}

fn dashboard_event_url(event_id: &str) -> Option<String> {
    std::env::var("CHATBOT_DASHBOARD_BASE_URL")
        .ok()
        .map(|value| value.trim_end_matches('/').to_owned())
        .filter(|value| !value.is_empty())
        .map(|base| format!("{base}/events/{event_id}"))
}

async fn provider_fixture_check(
    Json(request): Json<ProviderFixtureRequest>,
) -> Result<Json<Value>, Json<ErrorResponse>> {
    let fixture_name = request
        .provider_fixture
        .unwrap_or_else(|| "openrouter-tool-call".to_owned());
    if fixture_name.contains('/') || fixture_name.contains('\\') {
        return Err(internal_error("invalid provider fixture"));
    }
    let fixture_root =
        std::env::var("PROVIDER_FIXTURE_DIR").unwrap_or_else(|_| "/fixtures/providers".to_owned());
    let fixture: Value = serde_json::from_str(
        &fs::read_to_string(format!("{fixture_root}/{fixture_name}.json"))
            .map_err(internal_error)?,
    )
    .map_err(internal_error)?;
    let payload = &fixture["payload"];
    let message = &payload["choices"][0]["message"];
    let usage = &payload["usage"];
    Ok(Json(serde_json::json!({
        "ok": true,
        "provider": fixture["provider"],
        "text": parse_message_text(message),
        "tool_names": parse_provider_tool_names(payload),
        "prompt_tokens": usage.get("prompt_tokens").cloned().unwrap_or(Value::Null),
        "completion_tokens": usage.get("completion_tokens").cloned().unwrap_or(Value::Null),
    })))
}

async fn call_provider(
    fixture: &SkillFixture,
    prompt: &str,
    provider: &str,
    declared_tools: &[String],
) -> anyhow::Result<ProviderUsage> {
    if provider == "mock" {
        let metrics = &fixture.expected_event.metrics;
        return Ok(ProviderUsage {
            prompt_tokens: metrics["tokens_prompt_min"].clone(),
            completion_tokens: metrics["tokens_completion_min"].clone(),
            text: format!("Mock {} turn completed for: {prompt}", fixture.skill),
            tool_names: declared_tools.to_vec(),
            retries: metrics["retries"].as_u64().unwrap_or(0),
            provider: provider.to_owned(),
            model: Some("mock-script/v1".to_owned()),
        });
    }
    if provider == "openrouter" || provider == "gemini" {
        let is_gemini = provider == "gemini";
        let api_key_name = if is_gemini {
            "GEMINI_API_KEY"
        } else {
            "OPENROUTER_API_KEY"
        };
        let model_name = if is_gemini {
            "GEMINI_MODEL"
        } else {
            "OPENROUTER_MODEL"
        };
        let api_key = std::env::var(api_key_name).unwrap_or_default();
        let model = std::env::var(model_name).unwrap_or_default();
        anyhow::ensure!(
            !api_key.is_empty() && !api_key.contains("changeme") && !model.is_empty(),
            "{provider} requires an API key and model"
        );
        let endpoint = if is_gemini {
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        } else {
            "https://openrouter.ai/api/v1/chat/completions"
        };
        let response: Value = reqwest::Client::new()
            .post(endpoint)
            .bearer_auth(api_key)
            .json(&serde_json::json!({
                "model": model,
                "messages": [
                    { "role": "system", "content": format!("Run the {} local-stack scenario without revealing raw prompts.", fixture.skill) },
                    { "role": "user", "content": prompt }
                ],
                "tools": function_schemas(declared_tools),
                "tool_choice": "auto"
            }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let tool_names = {
            let names = parse_provider_tool_names(&response);
            if names.is_empty() {
                declared_tools.to_vec()
            } else {
                names
            }
        };
        return Ok(ProviderUsage {
            prompt_tokens: response["usage"]
                .get("prompt_tokens")
                .cloned()
                .unwrap_or(Value::Null),
            completion_tokens: response["usage"]
                .get("completion_tokens")
                .cloned()
                .unwrap_or(Value::Null),
            text: parse_message_text(&response["choices"][0]["message"])
                .unwrap_or_else(|| format!("{provider} completed {}.", fixture.skill)),
            tool_names,
            retries: 0,
            provider: provider.to_owned(),
            model: Some(model),
        });
    }
    if provider == "local" {
        let base_url = std::env::var("LOCAL_MODEL_BASE_URL")
            .unwrap_or_else(|_| "http://ollama:11434".to_owned())
            .trim_end_matches('/')
            .to_owned();
        let model = std::env::var("LOCAL_MODEL").unwrap_or_else(|_| "llama3.2:1b".to_owned());
        let response: Value = reqwest::Client::new()
            .post(format!("{base_url}/api/chat"))
            .json(&serde_json::json!({
                "model": model,
                "stream": false,
                "messages": [{ "role": "user", "content": prompt }]
            }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        return Ok(ProviderUsage {
            prompt_tokens: Value::Null,
            completion_tokens: Value::Null,
            text: response["message"]["content"]
                .as_str()
                .unwrap_or("Local model completed.")
                .to_owned(),
            tool_names: declared_tools.to_vec(),
            retries: 0,
            provider: provider.to_owned(),
            model: Some(model),
        });
    }
    anyhow::bail!("unsupported provider {provider}")
}

fn build_event(
    state: &AppState,
    fixture: &SkillFixture,
    usage: &ProviderUsage,
    tool_trace: &[ToolTraceEntry],
    prompt: &str,
    turn: u64,
    started_at: Instant,
) -> Value {
    let trace_names: Vec<_> = tool_trace
        .iter()
        .map(|trace_entry| trace_entry.tool_name.clone())
        .collect();
    let context = context_for_turn(fixture, &trace_names);
    let metrics = derive_metrics(&trace_names, usage.retries);
    let tokens_prompt = token_metric(
        &usage.prompt_tokens,
        metrics["tokens_prompt"].as_u64().unwrap_or(0),
        &usage.provider,
    );
    let tokens_completion = token_metric(
        &usage.completion_tokens,
        metrics["tokens_completion"].as_u64().unwrap_or(0),
        &usage.provider,
    );
    let user_hash = hash_text(prompt);
    let assistant_hash = hash_text(&usage.text);
    let mut event = serde_json::json!({
        "spec_version": "1.0",
        "event_id": Uuid::new_v4().to_string(),
        "correlation_id": format!("{}:{}", state.session_id, turn),
        "timestamp": rfc3339_now(),
        "framework_source": "chatbot-rs",
        "workspace_id": state.workspace_id,
        "identity": {
            "user_id": std::env::var("CHATBOT_USER_ID").unwrap_or_else(|_| "user-rs".to_owned()),
            "team_id": std::env::var("CHATBOT_TEAM_ID").unwrap_or_else(|_| "local-sdk-stacks".to_owned()),
        },
        "task": {
            "name": format!("{}: turn {} ({})", fixture.skill, turn, &user_hash[..8]),
            "category": fixture.expected_event.task["category"],
            "sub_category": fixture.expected_event.task["sub_category"],
            "outcome": fixture.expected_event.task["outcome"]
        },
        "metrics": {
            "duration_ms": started_at.elapsed().as_millis().max(1) as u64,
            "tokens_prompt": tokens_prompt,
            "tokens_completion": tokens_completion,
            "tool_call_count": metrics["tool_call_count"],
            "workflow_steps": metrics["workflow_steps"],
            "retries": metrics["retries"],
            "artifact_count": metrics["artifact_count"],
            "output_size_proxy": metrics["output_size_proxy"]
        },
        "context": context,
        "meta": {
            "sdk_language": "rust",
            "sdk_version": "0.5.1",
            "scoring_profile": state.scoring_profile,
            "extensions": {
                "chatbot.skill": fixture.skill,
                "chatbot.turn": turn,
                "chatbot.tool_trace": trace_names,
                "chatbot.provider": usage.provider.clone(),
                "chatbot.model": usage.model.clone(),
                "chatbot.user_sha256": user_hash,
                "chatbot.assistant_sha256": assistant_hash,
                "chatbot.user_chars": prompt.len(),
                "chatbot.assistant_chars": usage.text.len()
            }
        }
    });
    if let Ok(project_id) = std::env::var("CHATBOT_PROJECT_ID") {
        event["project_id"] = Value::String(project_id);
    }
    event
}

fn internal_error(error: impl std::fmt::Display) -> Json<ErrorResponse> {
    Json(ErrorResponse {
        ok: false,
        error: error.to_string(),
    })
}

fn rfc3339_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::from_secs(0))
        .as_secs();
    chrono_like_timestamp(seconds)
}

fn chrono_like_timestamp(seconds: u64) -> String {
    let datetime = time::OffsetDateTime::from_unix_timestamp(seconds as i64)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    datetime
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "2026-04-27T00:00:00Z".to_owned())
}
