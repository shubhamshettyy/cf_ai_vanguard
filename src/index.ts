import { Hono } from "hono";
import { cors } from "hono/cors";
import { VaultDOv2 } from "./vault";
import { runGovernor, estimateCost } from "./governor";
import { ApprovalWorkflow } from "./approval_flow";
import type { Env, ToolCall, LedgerEntry } from "./types";
import { buildVoiceBriefing, getPendingApproval } from "./voice_interface";
import { VanguardChatAgent } from "./chat_agent";
import { VanguardMcpProxy } from "./mcp_proxy";
import type { SessionMeta } from "./types";

// Re-export Durable Object and Workflow so Wrangler can find them
export { VaultDOv2, ApprovalWorkflow, VanguardChatAgent, VanguardMcpProxy };

const app = new Hono<{ Bindings: Env }>();

// Allow dashboard and demo agent to call this Worker
app.use("*", cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "X-Agent-ID", "X-Session-ID", "X-Agent-Goal"],
}));

// ─────────────────────────────────────────────
// GLOBAL ERROR HANDLER
// ─────────────────────────────────────────────
app.onError((err, c) => {
  console.error(`[Vanguard Error]: ${err.message}`, err.stack);
  return c.json({
    error: "Internal Server Error",
    message: err.message,
    stack: c.env.ENVIRONMENT === "dev" ? err.stack : undefined,
  }, 500);
});

// ─────────────────────────────────────────────
// HELPER: get the single global Vault DO instance
// We use a fixed name "global-vault" so all sessions
// share one DO (and one SQLite database)
// ─────────────────────────────────────────────
function getVault(env: Env): DurableObjectStub<VaultDOv2> {
  const id = env.VAULT.idFromName("global-vault");
  return env.VAULT.get(id);
}

// ─────────────────────────────────────────────
// HELPER: generate a unique ID for ledger entries
// ─────────────────────────────────────────────
function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

// ─────────────────────────────────────────────
// ROUTE: Health check
// ─────────────────────────────────────────────
app.get("/", (c) => {
  return c.json({ status: "Vanguard is running", timestamp: Date.now() });
});

// ─────────────────────────────────────────────
// ROUTE: Start a new agent session
// POST /session/start
// Body: { agentId: string, goal: string, budgetUSD?: number }
// ─────────────────────────────────────────────
app.post("/session/start", async (c) => {
  const body = await c.req.json<{
    agentId: string;
    goal: string;
    softLimitUSD?: number;
    hardLimitUSD?: number;
  }>();

  const sessionId = `sess_${generateId()}`;
  const vault = getVault(c.env);

  const softLimitUSD = body.softLimitUSD ?? parseFloat(c.env.SOFT_THRESHOLD);
  const hardLimitUSD = body.hardLimitUSD ?? parseFloat(c.env.HARD_LIMIT);

  await vault.initSession(sessionId, body.agentId, softLimitUSD, hardLimitUSD);

  await c.env.SESSIONS.put(
    sessionId,
    JSON.stringify({
      agentId: body.agentId,
      goal: body.goal,
      softLimitUSD,
      hardLimitUSD,
    } satisfies SessionMeta),
    { expirationTtl: 86400 }
  );

  return c.json({ sessionId, softLimitUSD, hardLimitUSD, message: "Session started" });
});

// ─────────────────────────────────────────────
// ROUTE: Core intercept — agent submits a tool call
// POST /tool/call
// Headers: X-Session-ID, X-Agent-Goal (optional override)
// Body: { toolName: string, toolArgs: Record<string, unknown> }
// ─────────────────────────────────────────────
app.post("/tool/call", async (c) => {
  const sessionId = c.req.header("X-Session-ID");
  if (!sessionId) {
    return c.json({ error: "Missing X-Session-ID header" }, 400);
  }

  // Load session metadata from KV
  const sessionRaw = await c.env.SESSIONS.get(sessionId);
  if (!sessionRaw) {
    return c.json({ error: "Session not found. Call /session/start first." }, 404);
  }
  const session = JSON.parse(sessionRaw) as {
    agentId: string;
    goal: string;
    budgetUSD: number;
  };

  const body = await c.req.json<{
    toolName: string;
    toolArgs: Record<string, unknown>;
  }>();

  const vault = getVault(c.env);

  // Check session status — block if terminated or paused
  const sessionTotal = await vault.getSessionTotal(sessionId);
  const hardLimit = (session as any).hardLimitUSD ?? (session as any).budgetUSD ?? parseFloat(c.env.HARD_LIMIT);


  if (sessionTotal >= hardLimit) {
    return c.json({
      approved: false,
      reason: `Hard limit of $${hardLimit.toFixed(2)} reached. Session terminated.`,
      sessionTotal,
    }, 402);
  }

  // Build the ToolCall object
  const toolCall: ToolCall = {
    id: generateId(),
    agentId: session.agentId,
    sessionId,
    toolName: body.toolName,
    toolArgs: body.toolArgs,
    estimatedCostUSD: estimateCost(body.toolName),
    timestamp: Date.now(),
  };

  // Load recent call history from KV for loop detection
  const historyRaw = await c.env.SESSIONS.get(`${sessionId}:history`);
  const recentCalls: ToolCall[] = historyRaw ? JSON.parse(historyRaw) : [];

  // Run the Governor
  const verdict = await runGovernor(
    c.env,
    toolCall,
    sessionTotal,
    recentCalls,
    session.goal
  );

  // Update call history (keep last 20)
  const updatedHistory = [...recentCalls, toolCall].slice(-20);
  await c.env.SESSIONS.put(
    `${sessionId}:history`,
    JSON.stringify(updatedHistory),
    { expirationTtl: 86400 }
  );

  const softLimit = (session as any).softLimitUSD ?? parseFloat(c.env.SOFT_THRESHOLD);
  const wouldExceedSoft = sessionTotal + verdict.estimatedCostUSD > softLimit;

  // If approved but pushing past soft threshold → trigger approval workflow
  if (verdict.approved && wouldExceedSoft) {
    await vault.pauseSession(sessionId);

    await c.env.SESSIONS.put(
    `${sessionId}:pending`,
    JSON.stringify({
        sessionId,
        toolCall,
        verdict,
        sessionTotal,
        agentGoal: session.goal,
        requestedAt: Date.now(),
    }),
    { expirationTtl: 86400 }
    );

    // Kick off the durable approval workflow
    await c.env.APPROVAL_WORKFLOW.create({
      params: {
        sessionId,
        toolCall,
        verdict,
        sessionTotal,
        agentGoal: session.goal,
      },
    });

    // Record in ledger as "pending"
    const entry: LedgerEntry = {
      id: toolCall.id,
      sessionId,
      toolName: toolCall.toolName,
      costUSD: verdict.estimatedCostUSD,
      approved: false,
      verdict: `PENDING_APPROVAL: ${verdict.reason}`,
      timestamp: Date.now(),
    };
    await vault.recordToolCall(entry);

    return c.json({
      approved: false,
      pending: true,
      reason: `Soft threshold exceeded. Approval workflow triggered. Session paused.`,
      sessionTotal,
      estimatedCost: verdict.estimatedCostUSD,
    }, 202);
  }

  // Record the final verdict in the Vault
  const entry: LedgerEntry = {
    id: toolCall.id,
    sessionId,
    toolName: toolCall.toolName,
    costUSD: verdict.approved ? verdict.estimatedCostUSD : 0,
    approved: verdict.approved,
    verdict: verdict.reason,
    timestamp: Date.now(),
  };

  const { newTotal, limitBreached } = await vault.recordToolCall(entry);

  return c.json({
    approved: verdict.approved,
    pending: false,
    reason: verdict.reason,
    riskScore: verdict.riskScore,
    isLoop: verdict.isLoop,
    estimatedCostUSD: verdict.estimatedCostUSD,
    sessionTotal: newTotal,
    limitBreached,
  });
});

// ─────────────────────────────────────────────
// ROUTE: Dashboard — get all sessions
// GET /dashboard/sessions
// ─────────────────────────────────────────────
app.get("/dashboard/sessions", async (c) => {
  const vault = getVault(c.env);
  const sessions = await vault.getAllSessions();
  return c.json(sessions);
});

// ─────────────────────────────────────────────
// ROUTE: Dashboard — get ledger for a session
// GET /dashboard/ledger/:sessionId
// ─────────────────────────────────────────────
app.get("/dashboard/ledger/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const vault = getVault(c.env);
  const ledger = await vault.getLedger(sessionId);
  return c.json(ledger);
});

// ─────────────────────────────────────────────
// ROUTE: Manual approval (used by voice interface
// and dashboard approve button)
// POST /approve/:sessionId
// Body: { approved: boolean }
// ─────────────────────────────────────────────
app.post("/approve/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const body = await c.req.json<{ approved: boolean }>();
  const vault = getVault(c.env);

  // Instantly apply the ledger update to overwrite PENDING_APPROVAL
  const pendingRaw = await c.env.SESSIONS.get(`${sessionId}:pending`);
  if (pendingRaw) {
    const pendingData = JSON.parse(pendingRaw);
    const { toolCall, verdict } = pendingData;
    
    await vault.recordToolCall({
      id: toolCall.id,
      sessionId,
      toolName: toolCall.toolName,
      costUSD: body.approved ? verdict.estimatedCostUSD : 0,
      approved: body.approved,
      verdict: body.approved ? "APPROVED_VIA_HUMAN" : "DENIED_VIA_HUMAN",
      timestamp: Date.now(),
    });
    
    await c.env.SESSIONS.delete(`${sessionId}:pending`);
  }

  if (body.approved) {
    await vault.resumeSession(sessionId);
  } else {
    await vault.terminateSession(sessionId);
  }

  // Store the approval decision in KV so the Workflow can pick it up
  await c.env.SESSIONS.put(
    `${sessionId}:approval`,
    JSON.stringify({ approved: body.approved, timestamp: Date.now() }),
    { expirationTtl: 3600 }
  );

  return c.json({ message: "Approval submitted instantly" });
});

// ─────────────────────────────────────────────
// ROUTE: Get pending approval details for voice UI
// GET /voice/pending/:sessionId
// Dashboard calls this to get the briefing text
// then uses Web Speech API to read it aloud
// ─────────────────────────────────────────────
app.get("/voice/pending/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const pending = await getPendingApproval(c.env, sessionId);

  if (!pending) {
    return c.json({ error: "No pending approval found" }, 404);
  }

  const briefing = buildVoiceBriefing({
    sessionId,
    toolName: pending.toolCall.toolName,
    estimatedCost: pending.verdict.estimatedCostUSD,
    sessionTotal: pending.sessionTotal,
    agentGoal: pending.agentGoal,
  });

  return c.json({ briefing, pending });
});

app.get("/debug/ai", async (c) => {
  try {
    const response = await c.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        { role: "user", content: "Reply with just the word: working" }
      ],
      max_tokens: 10,
    });
    return c.json({ success: true, response });
  } catch (err: any) {
    return c.json({ success: false, error: err.message ?? String(err) });
  }
});

app.get("/debug/governor", async (c) => {
  try {
    const response = await c.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        {
          role: "system",
          content: `You are a cost governance AI. Respond in valid JSON only. No markdown, no backticks, no explanation outside JSON.
Response format: {"approved": boolean, "reason": "one sentence", "riskScore": number}`
        },
        {
          role: "user",
          content: `Should an agent call "web_search" costing $0.005 when its goal is "search the web for Cloudflare docs"? Respond in JSON only.`
        }
      ],
      max_tokens: 150,
    });
    const raw = (response as any).response as string;
    return c.json({ raw, length: raw.length });
  } catch (err: any) {
    return c.json({ error: err.message ?? String(err) });
  }
});

app.get("/session/status/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  const vault = getVault(c.env);
  const sessions = await vault.getAllSessions();
  const session = sessions.find((s: any) => s.sessionId === sessionId);
  if (!session) return c.json({ error: "Not found" }, 404);
  return c.json({ 
    status: session.status,
    currentStep: (session as any).current_step || "Active",
    lastPlanRaw: (session as any).last_plan_raw || ""
  });
});

// ─────────────────────────────────────────────
// ROUTE: Chat agent — start a governed chat session
// POST /chat/session
// ─────────────────────────────────────────────
app.post("/chat/session", async (c) => {
  console.log("[Vanguard] Starting chat session...");
  let body;
  try {
    body = await c.req.json<{
      goal?: string;
      softLimitUSD?: number;
      hardLimitUSD?: number;
    }>();
  } catch (err) {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const sessionId = `chat_${generateId()}`;
  const softLimitUSD = body.softLimitUSD ?? parseFloat(c.env.SOFT_THRESHOLD || "0.05");
  const hardLimitUSD = body.hardLimitUSD ?? parseFloat(c.env.HARD_LIMIT || "1.00");

  console.log(`[Vanguard] Initializing session ${sessionId} in Vault...`);
  const vault = getVault(c.env);
  if (!vault) {
      throw new Error("Vault binding (env.VAULT) is missing or broken.");
  }

  await vault.initSession(sessionId, "chat-agent", softLimitUSD, hardLimitUSD);

  console.log(`[Vanguard] Storing metadata for ${sessionId} in KV...`);
  if (!c.env.SESSIONS) {
      throw new Error("SESSIONS KV binding is missing.");
  }

  await c.env.SESSIONS.put(
    sessionId,
    JSON.stringify({
      agentId: "chat-agent",
      goal: body.goal ?? "Answer user questions using available tools",
      softLimitUSD,
      hardLimitUSD,
    } satisfies SessionMeta),
    { expirationTtl: 86400 }
  );

  console.log(`[Vanguard] Session ${sessionId} started successfully.`);
  return c.json({ sessionId });
});

// Replace the /agents/* route:
app.all("/agents/:className/:sessionId", async (c) => {
  const { sessionId } = c.req.param();
  const id = c.env.CHAT_AGENT.idFromName(sessionId);
  const stub = c.env.CHAT_AGENT.get(id);

  // Forward the human-readable sessionId so the DO can use it for KV/Vault lookups
  const newReq = new Request(c.req.raw);
  newReq.headers.set("X-Session-ID", sessionId);

  return stub.fetch(newReq);
});

// Replace the /mcp/* route:
app.all("/mcp/:sessionId", async (c) => {
  const { sessionId } = c.req.param();
  const id = c.env.MCP_PROXY.idFromName(sessionId);
  const stub = c.env.MCP_PROXY.get(id);

  // Forward the human-readable sessionId
  const newReq = new Request(c.req.raw);
  newReq.headers.set("X-Session-ID", sessionId);

  return stub.fetch(newReq);
});

export default app;