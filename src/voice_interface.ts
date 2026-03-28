// Voice approval is handled browser-side using the Web Speech API.
// This file contains only the server-side helpers for pending approval state.
import type { Env, ToolCall, GovernorVerdict } from "./types";

export interface PendingApproval {
  sessionId: string;
  toolCall: ToolCall;
  verdict: GovernorVerdict;
  sessionTotal: number;
  agentGoal: string;
  requestedAt: number;
}

export function buildVoiceBriefing(params: {
  sessionId: string;
  toolName: string;
  estimatedCost: number;
  sessionTotal: number;
  agentGoal: string;
}): string {
  const { sessionId, toolName, estimatedCost, sessionTotal, agentGoal } = params;
  return `Vanguard alert. Budget threshold reached. ` +
    `Agent goal: ${agentGoal}. ` +
    `Requested tool: ${toolName}. ` +
    `Estimated cost: ${estimatedCost.toFixed(2)} dollars. ` +
    `Total spent this session: ${sessionTotal.toFixed(2)} dollars. ` +
    `Session ID: ${sessionId.slice(0, 8)}. ` +
    `Say Approve to allow this, or Deny to block it.`;
}

export async function getPendingApproval(
  env: Env,
  sessionId: string
): Promise<PendingApproval | null> {
  const raw = await env.SESSIONS.get(`${sessionId}:pending`);
  if (!raw) return null;
  return JSON.parse(raw) as PendingApproval;
}