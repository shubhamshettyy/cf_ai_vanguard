import type { VaultDOv2 } from "./vault";

export interface ToolCall {
  id: string;
  agentId: string;
  sessionId: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  estimatedCostUSD: number;
  timestamp: number;
}

export interface GovernorVerdict {
  approved: boolean;
  reason: string;
  riskScore: number;
  isLoop: boolean;
  estimatedCostUSD: number;
}

export interface LedgerEntry {
  id: string;
  sessionId: string;
  toolName: string;
  costUSD: number;
  approved: boolean;
  verdict: string;
  timestamp: number;
}

export interface SessionSummary {
  sessionId: string;
  agentId: string;
  totalSpentUSD: number;
  totalCalls: number;
  blockedCalls: number;
  startedAt: number;
  lastActiveAt: number;
  status: "active" | "paused" | "terminated" | "completed";
  softLimitUSD: number;
  hardLimitUSD: number;
}

// What we store in KV per session
export interface SessionMeta {
  agentId: string;
  goal: string;
  softLimitUSD: number;
  hardLimitUSD: number;
}

export interface Env {
  VAULT: DurableObjectNamespace<VaultDOv2>;
  APPROVAL_WORKFLOW: Workflow;
  SESSIONS: KVNamespace;
  AI: Ai;
  SOFT_THRESHOLD: string;
  HARD_LIMIT: string;
  CHAT_AGENT: DurableObjectNamespace;
  MCP_PROXY: DurableObjectNamespace;
  ENVIRONMENT?: "dev" | "prod";
}