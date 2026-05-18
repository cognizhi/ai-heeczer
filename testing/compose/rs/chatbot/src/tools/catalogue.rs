use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct ToolTraceEntry {
    pub tool_name: String,
    pub invoked_at_ms: usize,
    pub output_size: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct ToolContribution {
    pub tool_call_count: u64,
    pub workflow_steps: u64,
    pub tokens_prompt: u64,
    pub tokens_completion: u64,
    pub artifact_count: u64,
    pub output_size_proxy: f64,
}

pub fn trace_for_tools(active_tools: &[String]) -> Vec<ToolTraceEntry> {
    active_tools
        .iter()
        .enumerate()
        .map(|(index, tool_name)| ToolTraceEntry {
            tool_name: tool_name.clone(),
            invoked_at_ms: index * 25,
            output_size: output_size(tool_name),
        })
        .collect()
}

pub fn function_schemas(active_tools: &[String]) -> Vec<serde_json::Value> {
    active_tools
        .iter()
        .map(|tool_name| {
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": tool_name,
                    "description": format!("Synthetic {tool_name} tool used by the ai-heeczer local stack."),
                    "parameters": {
                        "type": "object",
                        "properties": { "input": { "type": "string" } },
                        "required": ["input"]
                    }
                }
            })
        })
        .collect()
}

fn output_size(tool_name: &str) -> f64 {
    contribution(tool_name).output_size_proxy
}

pub fn contribution(tool_name: &str) -> ToolContribution {
    match tool_name {
        "web_search" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 1,
            tokens_prompt: 500,
            tokens_completion: 0,
            artifact_count: 0,
            output_size_proxy: 0.0,
        },
        "code_executor" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 1,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 1,
            output_size_proxy: 0.5,
        },
        "document_reader" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 1,
            tokens_prompt: 2000,
            tokens_completion: 0,
            artifact_count: 0,
            output_size_proxy: 0.0,
        },
        "data_analyst" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 0,
            tokens_prompt: 0,
            tokens_completion: 800,
            artifact_count: 1,
            output_size_proxy: 1.0,
        },
        "plan_reviewer" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 1,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 0,
            output_size_proxy: 0.0,
        },
        "risk_checker" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 0,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 0,
            output_size_proxy: 0.0,
        },
        "summarizer" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 0,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 1,
            output_size_proxy: 0.8,
        },
        "diff_generator" => ToolContribution {
            tool_call_count: 1,
            workflow_steps: 0,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 1,
            output_size_proxy: 0.3,
        },
        _ => ToolContribution {
            tool_call_count: 0,
            workflow_steps: 0,
            tokens_prompt: 0,
            tokens_completion: 0,
            artifact_count: 0,
            output_size_proxy: 0.0,
        },
    }
}
