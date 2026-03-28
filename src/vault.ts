import { DurableObject } from "cloudflare:workers";
import type { LedgerEntry, SessionSummary, Env } from "./types";

export class VaultDOv2 extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    // Create tables if they don't exist yet
    try {
      console.log("[VaultDO] Initializing SQLite tables...");
      this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS ledger (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          cost_usd REAL NOT NULL,
          approved INTEGER NOT NULL,
          verdict TEXT NOT NULL,
          timestamp INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
          session_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          total_spent_usd REAL NOT NULL DEFAULT 0,
          total_calls INTEGER NOT NULL DEFAULT 0,
          blocked_calls INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL,
          last_active_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          soft_limit_usd REAL NOT NULL DEFAULT 0.5,
          hard_limit_usd REAL NOT NULL DEFAULT 10.0
      );

      CREATE INDEX IF NOT EXISTS idx_ledger_session ON ledger(session_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
      `);
      console.log("[VaultDO] SQLite tables ready.");

      // Migration: Add soft_limit_usd and hard_limit_usd if they are missing
      // We use try-catch because SQLite doesn't have "ADD COLUMN IF NOT EXISTS"
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE sessions ADD COLUMN soft_limit_usd REAL NOT NULL DEFAULT 0.5`);
        console.log("[VaultDO] Migrated: added soft_limit_usd");
      } catch (err) {}

      try {
        this.ctx.storage.sql.exec(`ALTER TABLE sessions ADD COLUMN hard_limit_usd REAL NOT NULL DEFAULT 10.0`);
        console.log("[VaultDO] Migrated: added hard_limit_usd");
      } catch (err) {}

      try {
        this.ctx.storage.sql.exec(`ALTER TABLE sessions ADD COLUMN current_step TEXT NOT NULL DEFAULT 'Thinking...'`);
        console.log("[VaultDO] Migrated: added current_step");
      } catch (err) {}

      try {
        this.ctx.storage.sql.exec(`ALTER TABLE sessions ADD COLUMN last_plan_raw TEXT DEFAULT ''`);
        console.log("[VaultDO] Migrated: added last_plan_raw");
      } catch (err) {}

    } catch (err: any) {
      console.error("[VaultDO] SQL initialization failed:", err.message);
      // Re-throw so the worker knows initialization failed
      throw err;
    }
  }

  initSession(
    sessionId: string,
    agentId: string,
    softLimitUSD: number = 0.5,
    hardLimitUSD: number = 10.0
    ): void {
    console.log(`[VaultDO] Initializing session: ${sessionId}`);
    const now = Date.now();
    try {
        this.ctx.storage.sql.exec(
            `INSERT OR IGNORE INTO sessions
            (session_id, agent_id, total_spent_usd, total_calls, blocked_calls,
            started_at, last_active_at, status, soft_limit_usd, hard_limit_usd, current_step, last_plan_raw)
            VALUES (?, ?, 0, 0, 0, ?, ?, 'active', ?, ?, 'Initialized', '')`,
            sessionId, agentId, now, now, softLimitUSD, hardLimitUSD
        );
        console.log(`[VaultDO] Session ${sessionId} row created.`);
    } catch (err: any) {
        console.error(`[VaultDO] Failed to record session ${sessionId}:`, err.message);
        throw err;
    }
  }

  // Update real-time progress for the HUD
  setCurrentStep(sessionId: string, step: string): void {
    try {
      this.ctx.storage.sql.exec(
        `UPDATE sessions SET current_step = ?, last_active_at = ? WHERE session_id = ?`,
        step, Date.now(), sessionId
      );
    } catch (err) {
      console.error("[VaultDO] Failed to update current_step:", err);
    }
  }

  setLastPlanRaw(sessionId: string, planRaw: string): void {
    try {
      this.ctx.storage.sql.exec(
        `UPDATE sessions SET last_plan_raw = ?, last_active_at = ? WHERE session_id = ?`,
        planRaw, Date.now(), sessionId
      );
    } catch (err) {
      console.error("[VaultDO] Failed to update last_plan_raw:", err);
    }
  }

  // Core method: record a tool call verdict and update balance atomically
  recordToolCall(entry: LedgerEntry): { newTotal: number; limitBreached: boolean } {
    const hardLimit = parseFloat(this.env.HARD_LIMIT);

    // Get current session total
    const row = this.ctx.storage.sql
      .exec(`SELECT total_spent_usd FROM sessions WHERE session_id = ?`, entry.sessionId)
      .one() as { total_spent_usd: number } | null;

    const currentTotal = row?.total_spent_usd ?? 0;
    const newTotal = entry.approved
      ? currentTotal + entry.costUSD
      : currentTotal;

    const limitBreached = newTotal >= hardLimit;

    // Write ledger entry (upsert to overwrite PENDING_APPROVAL)
    this.ctx.storage.sql.exec(
      `INSERT INTO ledger (id, session_id, tool_name, cost_usd, approved, verdict, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         approved=excluded.approved,
         verdict=excluded.verdict,
         cost_usd=excluded.cost_usd,
         timestamp=excluded.timestamp`,
      entry.id,
      entry.sessionId,
      entry.toolName,
      entry.costUSD,
      entry.approved ? 1 : 0,
      entry.verdict,
      entry.timestamp
    );

    // Update session atomically
    this.ctx.storage.sql.exec(
    `UPDATE sessions SET
        total_spent_usd = ?,
        total_calls = total_calls + 1,
        blocked_calls = blocked_calls + ?,
        last_active_at = ?,
        status = CASE
        WHEN status = 'paused' THEN 'paused'
        WHEN ? = 1 THEN 'terminated'
        ELSE 'active'
        END
    WHERE session_id = ?`,
    newTotal,
    entry.approved ? 0 : 1,
    Date.now(),
    limitBreached ? 1 : 0,
    entry.sessionId
    );

    return { newTotal, limitBreached };
  }

  // Check current spend for a session before allowing a tool call
  getSessionTotal(sessionId: string): number {
    const row = this.ctx.storage.sql
      .exec(`SELECT total_spent_usd FROM sessions WHERE session_id = ?`, sessionId)
      .one() as { total_spent_usd: number } | null;
    return row?.total_spent_usd ?? 0;
  }

  // Pause a session (while waiting for voice approval)
  pauseSession(sessionId: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE sessions SET status = 'paused' WHERE session_id = ?`,
      sessionId
    );
  }

  // Resume a session after voice approval
  resumeSession(sessionId: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE sessions SET status = 'active' WHERE session_id = ?`,
      sessionId
    );
  }

  // Terminate a session after denial
  terminateSession(sessionId: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE sessions SET status = 'terminated' WHERE session_id = ?`,
      sessionId
    );
  }

  // Dashboard: get all sessions
  getAllSessions(): SessionSummary[] {
    const rows = this.ctx.storage.sql
        .exec(`SELECT * FROM sessions ORDER BY last_active_at DESC LIMIT 50`)
        .toArray() as any[];

    return rows.map(r => ({
        sessionId: r.session_id,
        agentId: r.agent_id,
        totalSpentUSD: r.total_spent_usd,
        totalCalls: r.total_calls,
        blockedCalls: r.blocked_calls,
        startedAt: r.started_at,
        lastActiveAt: r.last_active_at,
        status: r.status,
        softLimitUSD: r.soft_limit_usd,
        hardLimitUSD: r.hard_limit_usd,
    }));
    }

  // Dashboard: get ledger entries for a specific session
  getLedger(sessionId: string): LedgerEntry[] {
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT * FROM ledger WHERE session_id = ? ORDER BY timestamp DESC LIMIT 100`,
        sessionId
      )
      .toArray() as any[];

    return rows.map(r => ({
      id: r.id,
      sessionId: r.session_id,
      toolName: r.tool_name,
      costUSD: r.cost_usd,
      approved: r.approved === 1,
      verdict: r.verdict,
      timestamp: r.timestamp,
    }));
  }
}