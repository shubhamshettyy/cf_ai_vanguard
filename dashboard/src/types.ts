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