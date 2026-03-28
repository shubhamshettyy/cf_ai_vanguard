import { DurableObject } from "cloudflare:workers";
import { runGovernor, estimateCost } from "./governor";
import type { Env, ToolCall, SessionMeta } from "./types";
import type { VaultDOv2 } from "./vault";

function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export class VanguardMcpProxy extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const body = await request.json() as {
      tool: string;
      args: Record<string, unknown>;
      sessionId?: string;
    };

    const sessionId = body.sessionId ?? this.ctx.id.toString();
    const result = await this.governedMcpCall(sessionId, body.tool, body.args, async () => {
      if (body.tool === "llm_completion") {
        const r = await this.env.AI.run(
          "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
          { messages: [{ role: "user", content: String(body.args.prompt ?? "") }], max_tokens: 300 }
        );
        return (r as any).response as string;
      }
      if (body.tool === "web_search") return `Search results for "${body.args.query}": articles found.`;
      if (body.tool === "image_generation") return `[Image generated: "${body.args.prompt}"]`;
      if (body.tool === "workers_deploy") return `Worker "${body.args.name}" deployed.`;
      return "Tool executed.";
    });

    return Response.json({ result });
  }

  private async governedMcpCall(
    sessionId: string,
    toolName: string,
    toolArgs: Record<string, unknown>,
    execute: () => Promise<string>
  ): Promise<string> {
    let sessionRaw = await this.env.SESSIONS.get(sessionId);
    if (!sessionRaw) {
      const defaultMeta: SessionMeta = {
        agentId: "mcp-client",
        goal: "MCP agent task",
        softLimitUSD: parseFloat(this.env.SOFT_THRESHOLD),
        hardLimitUSD: parseFloat(this.env.HARD_LIMIT),
      };
      await this.env.SESSIONS.put(sessionId, JSON.stringify(defaultMeta), { expirationTtl: 86400 });
      sessionRaw = JSON.stringify(defaultMeta);
    }

    const session = JSON.parse(sessionRaw) as SessionMeta;
    const vaultId = this.env.VAULT.idFromName("global-vault");
    const vault = this.env.VAULT.get(vaultId) as DurableObjectStub<VaultDOv2>;

    await vault.initSession(sessionId, session.agentId, session.softLimitUSD, session.hardLimitUSD);
    const sessionTotal = await vault.getSessionTotal(sessionId);

    if (sessionTotal >= session.hardLimitUSD) return `Hard limit of $${session.hardLimitUSD} reached.`;

    const toolCall: ToolCall = {
      id: generateId(), agentId: session.agentId, sessionId,
      toolName, toolArgs, estimatedCostUSD: estimateCost(toolName), timestamp: Date.now(),
    };

    const historyRaw = await this.env.SESSIONS.get(`${sessionId}:history`);
    const recentCalls: ToolCall[] = historyRaw ? JSON.parse(historyRaw) : [];
    const verdict = await runGovernor(this.env, toolCall, sessionTotal, recentCalls, session.goal);

    await this.env.SESSIONS.put(
      `${sessionId}:history`,
      JSON.stringify([...recentCalls, toolCall].slice(-20)),
      { expirationTtl: 86400 }
    );

    if (!verdict.approved) {
      await vault.recordToolCall({
        id: toolCall.id, sessionId, toolName, costUSD: 0,
        approved: false, verdict: verdict.reason, timestamp: Date.now(),
      });
      return `Blocked: ${verdict.reason}`;
    }

    const result = await execute();
    await vault.recordToolCall({
      id: toolCall.id, sessionId, toolName,
      costUSD: verdict.estimatedCostUSD, approved: true,
      verdict: verdict.reason, timestamp: Date.now(),
    });
    return result;
  }
}