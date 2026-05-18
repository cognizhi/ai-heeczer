import pytest

from testing.tests.smoke.harness import (
    SKILLS,
    assert_high_effort_scores_above_ci_triage,
    auto_prompt_cases,
    provider_payload_cases,
    run_auto_skill_case,
    run_provider_payload_case,
    run_skill_case,
)

SDK = "pydanticai"


@pytest.mark.parametrize("skill", SKILLS)
def test_pydanticai_stack_skill(skill: str) -> None:
    run_skill_case(SDK, skill)


@pytest.mark.parametrize("prompt_case", auto_prompt_cases(), ids=lambda case: case["prompt_id"])
def test_pydanticai_stack_auto_skill(prompt_case: dict[str, str]) -> None:
    run_auto_skill_case(SDK, prompt_case)


@pytest.mark.parametrize("provider_case", provider_payload_cases(), ids=lambda case: case["fixture_name"])
def test_pydanticai_stack_provider_payload_parser(provider_case: dict[str, object]) -> None:
    run_provider_payload_case(SDK, provider_case)


def test_pydanticai_stack_adapter_shape() -> None:
    body = run_skill_case(SDK, "architecture")
    event = body["event"]
    assert event["meta"]["extensions"]["chatbot.skill"] == "architecture"
    assert event["meta"]["extensions"]["chatbot.adapter_event_id"] == event["event_id"]
    assert event["task"]["category"] == "planning_architecture"


def test_pydanticai_stack_high_effort_skills_score_above_ci_triage() -> None:
    assert_high_effort_scores_above_ci_triage(SDK)
