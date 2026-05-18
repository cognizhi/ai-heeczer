from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[3]
PROVIDER_FIXTURE_DIR = ROOT / "testing" / "tests" / "fixtures" / "providers"
SUPPORTED_TOOLS = {
    "web_search",
    "code_executor",
    "document_reader",
    "data_analyst",
    "plan_reviewer",
    "risk_checker",
    "summarizer",
    "diff_generator",
}


def fixture_ids() -> list[Path]:
    return sorted(PROVIDER_FIXTURE_DIR.glob("*.json"))


def parse_message_text(message: dict[str, Any]) -> str | None:
    content = message.get("content")
    if isinstance(content, str) and content.strip():
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                text = part.get("text") or part.get("content")
                if isinstance(text, str):
                    parts.append(text)
        text = "\n".join(item for item in parts if item).strip()
        return text or None
    return None


def parse_tool_names(payload: dict[str, Any]) -> list[str]:
    names: list[str] = []
    message = ((payload.get("choices") or [{}])[0].get("message") or {})
    for tool_call in message.get("tool_calls") or []:
        name = ((tool_call or {}).get("function") or {}).get("name")
        if name in SUPPORTED_TOOLS:
            names.append(name)
    return names


@pytest.mark.parametrize("fixture_path", fixture_ids(), ids=lambda path: path.stem)
def test_provider_payload_parser_contract(fixture_path: Path) -> None:
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    payload = fixture["payload"]
    expected = fixture["expected"]
    message = payload["choices"][0]["message"]
    usage = payload["usage"]

    assert parse_message_text(message) == expected["text"]
    assert parse_tool_names(payload) == expected["tool_names"]
    assert usage["prompt_tokens"] == expected["prompt_tokens"]
    assert usage["completion_tokens"] == expected["completion_tokens"]
