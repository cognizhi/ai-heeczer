from __future__ import annotations

import hashlib
import json
import os
import time
import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from heeczer import HeeczerClient, __version__
from heeczer.adapters.pydantic_ai import instrument_pydanticai_agent
from skills.catalogue import active_tools, load_skill
from tools.catalogue import TOOL_CONTRIBUTIONS, function_schemas, pydantic_ai_tools, trace_for_tools

app = FastAPI(title="ai-heeczer PydanticAI local stack")
workspace_id = os.environ.get("CHATBOT_WORKSPACE_ID", "local-test-pydanticai")
scoring_profile = os.environ.get("CHATBOT_SCORING_PROFILE", "default")
heeczer_client = HeeczerClient(base_url=os.environ.get("HEECZER_BASE_URL", "http://heeczer-ingest:8080"))
ui_template_path = os.environ.get("CHATBOT_UI_TEMPLATE", "/fixtures/ui/chat.html")
provider_fixture_dir = os.environ.get("PROVIDER_FIXTURE_DIR", "/fixtures/providers")
session_id = os.environ.get("CHATBOT_SESSION_ID", str(uuid.uuid4()))


class ChatRequest(BaseModel):
    skill: str | None = None
    prompt: str | None = None
    provider: str | None = None
    turn: int | None = None


class ProviderFixtureRequest(BaseModel):
    provider_fixture: str = "openrouter-tool-call"


class MockRunResult:
    def __init__(self, usage: dict[str, Any]) -> None:
        self.output = usage["text"]
        self._usage = {
            "input_tokens": usage["prompt_tokens"] or 0,
            "output_tokens": usage["completion_tokens"] or 0,
            "tool_calls": usage["tool_calls"],
            "retries": usage["retries"],
        }

    def usage(self) -> dict[str, Any]:
        return self._usage


class MockPydanticAgent:
    def __init__(self, name: str, usage: dict[str, Any]) -> None:
        self.name = name
        self._usage = usage

    async def run(self, prompt: str) -> MockRunResult:
        return MockRunResult(self._usage)


class TransformingAdapterClient:
    def __init__(self, fixture_event: dict[str, Any]) -> None:
        self.fixture_event = fixture_event
        self.last_submission: dict[str, Any] | None = None
        self.submitted_event: dict[str, Any] | None = None

    async def ingest_event(self, *, workspace_id: str, event: dict[str, Any]) -> dict[str, Any]:
        adapted_event = dict(event)
        adapted_event["task"] = {**event.get("task", {}), **self.fixture_event["task"]}
        adapted_event["metrics"] = {**event.get("metrics", {}), **self.fixture_event["metrics"]}
        adapted_event["context"] = self.fixture_event["context"]
        adapted_event["correlation_id"] = self.fixture_event["correlation_id"]
        adapted_event["identity"] = self.fixture_event["identity"]
        adapted_event["meta"] = {
            **event.get("meta", {}),
            **self.fixture_event["meta"],
            "extensions": {
                **(event.get("meta", {}).get("extensions") or {}),
                **self.fixture_event["meta"]["extensions"],
                "chatbot.adapter_event_id": event["event_id"],
            },
        }
        if project_id := self.fixture_event.get("project_id"):
            adapted_event["project_id"] = project_id
        self.submitted_event = adapted_event
        self.last_submission = await heeczer_client.ingest_event(workspace_id=workspace_id, event=adapted_event)
        return self.last_submission


@app.get("/healthz")
async def healthz() -> dict[str, bool]:
    return {"ok": True}


@app.get("/", response_class=HTMLResponse)
async def root() -> str:
    try:
        with open(ui_template_path, encoding="utf-8") as fh:
            return fh.read().replace("__STACK_TITLE__", "ai-heeczer PydanticAI stack").replace(
                "__STACK_LABEL__", "python / pydanticai"
            )
    except OSError:
        return "<html><body><h1>ai-heeczer PydanticAI stack</h1></body></html>"


def hash_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def infer_skill(prompt: str) -> str:
    lower = prompt.lower()
    if any(token in lower for token in ["failing ci", "ci job", "pipeline", "workflow failure", "build failure"]):
        return "ci_triage"
    if any(token in lower for token in ["root cause", "production incident", "prod incident", "outage", "incident"]):
        return "rca"
    if any(token in lower for token in ["compliance", "policy decision", "regulatory", "audit finding"]):
        return "compliance"
    if any(token in lower for token in ["architecture plan", "architecture review", "system design", "design review"]):
        return "architecture"
    if any(token in lower for token in ["summarize", "summary", "design doc", "document"]):
        return "doc_summary"
    if any(token in lower for token in ["api client", "code", "patch", "diff", "implementation", "generate"]):
        return "code_gen"
    return "doc_summary"


def resolve_fixture(requested_skill: str | None, prompt: str) -> dict[str, Any]:
    return load_skill(requested_skill if requested_skill and requested_skill != "auto" else infer_skill(prompt))


def parse_message_text(message: dict[str, Any] | None) -> str | None:
    if not message:
        return None
    content = message.get("content")
    if isinstance(content, str) and content.strip():
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                if isinstance(part.get("text"), str):
                    parts.append(part["text"])
                elif isinstance(part.get("content"), str):
                    parts.append(part["content"])
        text = "\n".join(item for item in parts if item).strip()
        return text or None
    return None


def parse_provider_tool_names(payload: dict[str, Any]) -> list[str]:
    supported = set(TOOL_CONTRIBUTIONS.keys())
    names: list[str] = []
    for tool_call in (((payload.get("choices") or [{}])[0].get("message") or {}).get("tool_calls") or []):
        name = ((tool_call or {}).get("function") or {}).get("name")
        if name in supported:
            names.append(name)
    for item in payload.get("output") or []:
        name = item.get("name") or ((item.get("function") or {}).get("name")) or ((item.get("call") or {}).get("name"))
        if name in supported:
            names.append(name)
    return names


def base_context_for_skill(skill: str) -> dict[str, Any]:
    return dict(
        {
            "code_gen": {"risk_class": "medium", "human_in_loop": False, "review_required": False},
            "rca": {"risk_class": "high", "human_in_loop": True, "review_required": True},
            "doc_summary": {"risk_class": "medium", "human_in_loop": True, "review_required": True},
            "compliance": {
                "risk_class": "high",
                "human_in_loop": True,
                "review_required": True,
                "temperature": 0.0,
            },
            "ci_triage": {"risk_class": "low", "human_in_loop": False, "review_required": False},
            "architecture": {"risk_class": "medium", "human_in_loop": False, "review_required": True},
        }.get(skill, {"risk_class": "medium", "human_in_loop": False, "review_required": False})
    )


def risk_rank(value: Any) -> int:
    return {"low": 1, "medium": 2, "high": 3}.get(value, 0)


def risk_checker_score(fixture: dict[str, Any]) -> float:
    for step in fixture["mock_script"]:
        if step["tool"] == "risk_checker":
            return float((step.get("stub_output") or {}).get("risk_score", 0.7))
    return 0.7


def context_for_turn(fixture: dict[str, Any], tool_names: list[str]) -> dict[str, Any]:
    context = base_context_for_skill(fixture["skill"])
    if "plan_reviewer" in tool_names:
        context["review_required"] = True
    if "risk_checker" in tool_names:
        risk = "high" if risk_checker_score(fixture) >= 0.7 else "medium"
        if risk_rank(risk) > risk_rank(context.get("risk_class")):
            context["risk_class"] = risk
    context["tags"] = ["local-stack", "pydanticai", fixture["skill"]]
    return context


def derive_metrics(tool_names: list[str], retries: int) -> dict[str, Any]:
    metrics = {
        "tool_call_count": 0,
        "workflow_steps": 0,
        "retries": retries,
        "artifact_count": 0,
        "output_size_proxy": 0.0,
        "tokens_prompt": 0,
        "tokens_completion": 0,
    }
    for tool_name in tool_names:
        contribution = TOOL_CONTRIBUTIONS[tool_name]
        metrics["tool_call_count"] += contribution["tool_call_count"]
        metrics["workflow_steps"] += contribution["workflow_steps"]
        metrics["artifact_count"] += contribution["artifact_count"]
        metrics["output_size_proxy"] += contribution["output_size_proxy"]
        metrics["tokens_prompt"] += contribution["tokens_prompt"]
        metrics["tokens_completion"] += contribution["tokens_completion"]
    metrics["output_size_proxy"] = round(metrics["output_size_proxy"], 1)
    return metrics


def token_metric(raw: int | float | None, tool_contribution: int, provider: str) -> int | float | None:
    if provider == "mock":
        return raw
    return raw + tool_contribution if raw is not None else None


def dashboard_event_url(event_id: str) -> str | None:
    if not (base_url := os.environ.get("CHATBOT_DASHBOARD_BASE_URL")):
        return None
    return f"{base_url.rstrip('/')}/events/{event_id}"


async def call_provider(fixture: dict[str, Any], prompt: str, provider: str, declared_tools: list[str]) -> dict[str, Any]:
    if provider == "mock":
        metrics = fixture["expected_event"]["metrics"]
        return {
            "prompt_tokens": metrics["tokens_prompt_min"],
            "completion_tokens": metrics["tokens_completion_min"],
            "tool_calls": len(declared_tools),
            "retries": metrics["retries"],
            "tool_names": declared_tools,
            "provider": provider,
            "model": "mock-script/v1",
            "text": f"Mock {fixture['skill']} turn completed for: {prompt}",
        }

    if provider in {"openrouter", "gemini"}:
        is_gemini = provider == "gemini"
        api_key = os.environ.get("GEMINI_API_KEY" if is_gemini else "OPENROUTER_API_KEY")
        model = os.environ.get("GEMINI_MODEL" if is_gemini else "OPENROUTER_MODEL")
        if not api_key or not model or "changeme" in api_key:
            raise HTTPException(status_code=400, detail=f"{provider} requires an API key and model")
        endpoint = (
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            if is_gemini
            else "https://openrouter.ai/api/v1/chat/completions"
        )
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(
                endpoint,
                headers={"authorization": f"Bearer {api_key}", "content-type": "application/json"},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": f"Run the {fixture['skill']} PydanticAI local-stack scenario without revealing raw prompts."},
                        {"role": "user", "content": prompt},
                    ],
                    "tools": function_schemas(declared_tools),
                    "tool_choice": "auto",
                },
            )
            response.raise_for_status()
            payload = response.json()
        usage = payload.get("usage") or {}
        return {
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
            "tool_calls": len(parse_provider_tool_names(payload) or declared_tools),
            "retries": 0,
            "tool_names": parse_provider_tool_names(payload) or declared_tools,
            "provider": provider,
            "model": model,
            "text": parse_message_text(((payload.get("choices") or [{}])[0].get("message")) or {}) or f"{provider} completed {fixture['skill']}.",
        }

    if provider == "local":
        base_url = os.environ.get("LOCAL_MODEL_BASE_URL", "http://ollama:11434").rstrip("/")
        model = os.environ.get("LOCAL_MODEL", "llama3.2:1b")
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                f"{base_url}/api/chat",
                json={"model": model, "stream": False, "messages": [{"role": "user", "content": prompt}]},
            )
            response.raise_for_status()
            payload = response.json()
        return {
            "prompt_tokens": None,
            "completion_tokens": None,
            "tool_calls": len(declared_tools),
            "retries": 0,
            "tool_names": declared_tools,
            "provider": provider,
            "model": model,
            "text": (payload.get("message") or {}).get("content") or "Local model completed.",
        }

    raise HTTPException(status_code=400, detail=f"unsupported provider {provider}")


def build_event(
    fixture: dict[str, Any],
    usage: dict[str, Any],
    tool_names: list[str],
    prompt: str,
    turn: int,
    started: float,
) -> dict[str, Any]:
    expected = fixture["expected_event"]
    metrics = derive_metrics(tool_names, int(usage["retries"]))
    tokens_prompt = token_metric(usage["prompt_tokens"], metrics["tokens_prompt"], usage["provider"])
    tokens_completion = token_metric(
        usage["completion_tokens"], metrics["tokens_completion"], usage["provider"]
    )
    context = context_for_turn(fixture, tool_names)
    event = {
        "spec_version": "1.0",
        "event_id": str(uuid.uuid4()),
        "correlation_id": f"{session_id}:{turn}",
        "timestamp": datetime.now(UTC).isoformat(),
        "framework_source": "chatbot-pydanticai",
        "workspace_id": workspace_id,
        "identity": {
            "user_id": os.environ.get("CHATBOT_USER_ID", "user-pydanticai"),
            "team_id": os.environ.get("CHATBOT_TEAM_ID", "local-sdk-stacks"),
        },
        "task": {"name": f"{fixture['skill']}: turn {turn} ({hash_text(prompt)[:8]})", **expected["task"]},
        "metrics": {
            "duration_ms": max(1, int((time.monotonic() - started) * 1000)),
            "tokens_prompt": tokens_prompt,
            "tokens_completion": tokens_completion,
            "tool_call_count": metrics["tool_call_count"],
            "workflow_steps": metrics["workflow_steps"],
            "retries": metrics["retries"],
            "artifact_count": metrics["artifact_count"],
            "output_size_proxy": metrics["output_size_proxy"],
        },
        "context": context,
        "meta": {
            "sdk_language": "python",
            "sdk_version": __version__,
            "scoring_profile": scoring_profile,
            "extensions": {
                "chatbot.skill": fixture["skill"],
                "chatbot.turn": turn,
                "chatbot.tool_trace": tool_names,
                "chatbot.provider": usage["provider"],
                "chatbot.model": usage["model"],
                "chatbot.user_sha256": hash_text(prompt),
                "chatbot.assistant_sha256": hash_text(usage["text"]),
                "chatbot.user_chars": len(prompt),
                "chatbot.assistant_chars": len(usage["text"]),
            },
        },
    }
    if project_id := os.environ.get("CHATBOT_PROJECT_ID"):
        event["project_id"] = project_id
    return event


@app.post("/provider-fixture-check")
async def provider_fixture_check(request: ProviderFixtureRequest) -> dict[str, Any]:
    if not request.provider_fixture.replace("-", "").replace("_", "").replace(".", "").isalnum():
        raise HTTPException(status_code=400, detail="invalid provider fixture")
    path = os.path.join(provider_fixture_dir, f"{request.provider_fixture}.json")
    with open(path, encoding="utf-8") as fh:
        fixture = json.load(fh)
    payload = fixture["payload"]
    message = ((payload.get("choices") or [{}])[0].get("message") or {})
    usage = payload.get("usage") or {}
    return {
        "ok": True,
        "provider": fixture["provider"],
        "text": parse_message_text(message),
        "tool_names": parse_provider_tool_names(payload),
        "prompt_tokens": usage.get("prompt_tokens"),
        "completion_tokens": usage.get("completion_tokens"),
    }


@app.post("/chat")
async def chat(request: ChatRequest) -> dict[str, Any]:
    started = time.monotonic()
    prompt = request.prompt or "Summarize this local SDK stack."
    fixture = resolve_fixture(request.skill, prompt)
    provider = request.provider or os.environ.get("LLM_PROVIDER", "mock")
    turn = max(1, request.turn or 1)
    declared_tools = active_tools(fixture)
    usage = await call_provider(fixture, prompt, provider, declared_tools)
    tool_names = usage["tool_names"] or declared_tools
    _declared_tools = pydantic_ai_tools(tool_names)
    event = build_event(fixture, usage, tool_names, prompt, turn, started)
    adapter_client = TransformingAdapterClient(event)
    agent = MockPydanticAgent(f"heeczer-{fixture['skill']}", usage)
    instrumented = instrument_pydanticai_agent(
        agent=agent,
        client=adapter_client,
        workspace_id=workspace_id,
        task_name=f"{fixture['skill']}: turn {turn}",
        task_category=fixture["expected_event"]["task"]["category"],
        framework_source="chatbot-pydanticai",
        sdk_language="python",
        sdk_version=__version__,
    )
    result = await instrumented.run(prompt)
    if adapter_client.last_submission is None:
        raise HTTPException(status_code=500, detail="PydanticAI adapter did not submit an event")
    if adapter_client.submitted_event is None:
        raise HTTPException(status_code=500, detail="PydanticAI adapter event was not captured")
    return {
        "ok": True,
        "skill": fixture["skill"],
        "provider": provider,
        "model": usage["model"],
        "turn": turn,
        "event_id": adapter_client.last_submission["event_id"],
        "reply": result.output,
        "tool_trace": trace_for_tools(tool_names),
        "event": adapter_client.submitted_event,
        "score_result": adapter_client.last_submission["score"],
        "dashboard_event_url": dashboard_event_url(adapter_client.last_submission["event_id"]),
    }
