import type { Env, ToolCall, GovernorVerdict } from "./types";

// Estimated costs in USD per call for common tools
// These are conservative estimates — you can tune them
const TOOL_COST_MAP: Record<string, number> = {
  // Agent Tools (mapped to chat_agent.ts)
  "web_search": 0.005,
  "analyze_and_summarize": 0.03,
  "generate_image": 0.08, // Exceeds default $0.05 threshold
  "deploy_worker": 0.12,

  // Legacy/System Tools
  "workers_deploy": 0.02,
  "workers_delete": 0.01,
  "dns_update": 0.01,
  "kv_write": 0.001,
  "kv_read": 0.0005,
  "r2_upload": 0.015,
  "r2_download": 0.005,
  "llm_completion": 0.05,
  "llm_embedding": 0.005,
  "image_generation": 0.08,
  "web_scrape": 0.01,
  "http_request": 0.001,
  "default": 0.01,
};

export function estimateCost(toolName: string): number {
  return TOOL_COST_MAP[toolName] ?? TOOL_COST_MAP["default"];
}

// Detect if recent call history looks like a loop
function detectLoop(recentCalls: ToolCall[]): boolean {
  if (recentCalls.length < 4) return false;

  // Check if the last 4 calls are the same tool
  const last4 = recentCalls.slice(-4);
  const allSameTool = last4.every(c => c.toolName === last4[0].toolName);
  if (allSameTool) return true;

  // Check if spending is accelerating (each call costs more than previous)
  const last4Costs = last4.map(c => c.estimatedCostUSD);
  const isAccelerating =
    last4Costs[3] > last4Costs[2] &&
    last4Costs[2] > last4Costs[1] &&
    last4Costs[1] > last4Costs[0];
  if (isAccelerating) return true;

  // Check call frequency: more than 10 calls in last 60 seconds
  const now = Date.now();
  const callsInLastMinute = recentCalls.filter(
    c => now - c.timestamp < 60_000
  ).length;
  if (callsInLastMinute > 10) return true;

  return false;
}

export async function runGovernor(
  env: Env,
  toolCall: ToolCall,
  sessionTotal: number,
  recentCalls: ToolCall[],
  agentGoal: string
): Promise<GovernorVerdict> {
  const estimatedCost = estimateCost(toolCall.toolName);
  const isLoop = detectLoop(recentCalls);
  const softThreshold = parseFloat(env.SOFT_THRESHOLD);

  // Fast-path: if it's clearly a loop, reject immediately without LLM call
  if (isLoop) {
    return {
      approved: false,
      reason: `Loop detected: ${toolCall.toolName} called ${recentCalls.filter(c => c.toolName === toolCall.toolName).length} times recently`,
      riskScore: 95,
      isLoop: true,
      estimatedCostUSD: estimatedCost,
    };
  }

  // Fast-path: if cost is tiny and we're well under threshold, approve immediately
  if (estimatedCost <= 0.005 && sessionTotal < softThreshold * 0.5) {
    return {
      approved: true,
      reason: "Low cost, well within budget",
      riskScore: 5,
      isLoop: false,
      estimatedCostUSD: estimatedCost,
    };
  }

  // Full LLM reasoning for everything else
  const systemPrompt = `You are Vanguard, an autonomous FinOps governor for AI agents.
Your job is to evaluate whether a tool call is economically rational given the agent's stated goal.

You must respond in valid JSON only. No explanation outside the JSON.

Response format:
{
  "approved": boolean,
  "reason": "one sentence explanation",
  "riskScore": number between 0 and 100
}

Rules:
- Approve if the tool call is clearly necessary for the stated goal
- Reject if the call looks redundant, wasteful, or unrelated to the goal
- Reject if approving would push total session spend significantly over budget
- Risk score 0-30: routine call, approve. 31-60: borderline, apply scrutiny. 61-100: reject or escalate
- Be concise. Reason must be under 20 words.`;

  const userMessage = `Agent goal: "${agentGoal}"

Tool call requested:
- Tool: ${toolCall.toolName}
- Args: ${JSON.stringify(toolCall.toolArgs)}
- Estimated cost: $${estimatedCost.toFixed(4)}

Session context:
- Total spent so far: $${sessionTotal.toFixed(4)}
- Soft threshold: $${softThreshold.toFixed(2)}
- Recent calls (last 5): ${recentCalls
    .slice(-5)
    .map(c => c.toolName)
    .join(" → ")}

Is this tool call economically rational? Respond in JSON only.`;

  try {
    const response = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      max_tokens: 150,
      temperature: 0.1,
    });

    const raw = (response as any).response;

    // Handle both cases: already an object, or a string needing parsing
    const parsed = typeof raw === "string"
      ? JSON.parse(raw.replace(/```json|```/g, "").trim())
      : raw;

    return {
      approved: Boolean(parsed.approved),
      reason: String(parsed.reason ?? "No reason provided"),
      riskScore: Number(parsed.riskScore ?? 50),
      isLoop: false,
      estimatedCostUSD: estimatedCost,
    };
  } catch (err) {
    console.error("Governor LLM error:", err);
    return {
      approved: false,
      reason: "Governor error — failing safe, call blocked",
      riskScore: 100,
      isLoop: false,
      estimatedCostUSD: estimatedCost,
    };
  }
}