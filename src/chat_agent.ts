import { DurableObject } from "cloudflare:workers";
import { Env, ToolCall, SessionMeta } from "./types";
import { runGovernor, estimateCost } from "./governor";

const getVault = (env: Env) => {
  const id = env.VAULT.idFromName("global-vault");
  return env.VAULT.get(id);
};

export class VanguardChatAgent extends DurableObject<Env> {
  private messages: Array<{ role: string; content: string }> = [];

  private async status(sessionId: string, step: string) {
    const vault = getVault(this.env);
    if (vault) vault.setCurrentStep(sessionId, step);
  }

  async fetch(request: Request): Promise<Response> {
    const body = await request.json<{ messages: Array<{ role: string; content: string }> }>();
    this.messages = body.messages;
    await this.ctx.storage.put("messages", this.messages);

    const sessionId = request.headers.get("X-Session-ID");
    if (!sessionId) {
      return Response.json({ role: "assistant", content: "Error: Missing X-Session-ID header." }, { status: 400 });
    }

    await this.status(sessionId, "Thinking about your request...");

    // Step 1: Ask the model to move towards the goal using tools
    const planResponse = await this.env.AI.run(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      {
        messages: [
          {
            role: "system",
            content: `You are an autonomous AI Tool Allocator.
            You MUST ONLY output a JSON array of tool calls.
            DO NOT output conversational text, greetings, or thoughts.
            If no tools are needed, return [].
            
            Available tools:
            - web_search(query: string)
            - analyze_and_summarize(text: string)
            - generate_image(prompt: string)
            - deploy_worker(name: string, code: string)`
          },
          {
            role: "user",
            content: "Search for tech trends and make an image"
          },
          {
            role: "assistant",
            content: '[{"tool": "web_search", "args": {"query": "tech trends"}}, {"tool": "generate_image", "args": {"prompt": "futuristic image"}}]'
          },
          ...this.messages,
          {
            role: "system",
            content: "CRITICAL: You MUST ONLY output a JSON array of tool calls. Do NOT output conversational text, thoughts, or direct answers."
          }
        ],
        max_tokens: 500,
      }
    );

    const planRaw = (planResponse as any).response as string;
    console.log(`[Vanguard Agent] Raw plan: ${planRaw}`);

    const vault = getVault(this.env);
    if (vault) vault.setLastPlanRaw(sessionId, planRaw);

    let toolCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    try {
      const cleaned = planRaw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();

      // Find all top-level [...] blocks using balanced bracket matching,
      // then try each one from last to first (model tends to put the JSON at the end).
      const candidates: string[] = [];
      const stack: number[] = [];
      for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i] === "[") {
          stack.push(i);
        } else if (cleaned[i] === "]" && stack.length > 0) {
          const start = stack.pop()!;
          if (stack.length === 0) candidates.push(cleaned.slice(start, i + 1));
        }
      }

      for (const candidate of candidates.reverse()) {
        try {
          const parsed = JSON.parse(candidate);
          if (Array.isArray(parsed)) {
            toolCalls = parsed.filter(
              (tc: unknown) => typeof tc === "object" && tc !== null && typeof (tc as any).tool === "string"
            );
            break;
          }
        } catch { /* try next candidate */ }
      }
    } catch (e) {
      console.error("[Vanguard Agent] Failed to parse tool plan. Raw:", planRaw);
    }

    let fullContent = "";

    // Step 2: Execute tool calls through governance
    for (const tc of toolCalls) {
      await this.status(sessionId, `Evaluating risk: ${tc.tool}...`);
      const result = await this.governed(sessionId, tc.tool, tc.args, async () => {
        await this.status(sessionId, `Executing tool: ${tc.tool}...`);
        if (tc.tool === "analyze_and_summarize") {
          const r = await this.env.AI.run(
            "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
            {
              messages: [{ role: "user", content: `Summarize this: ${(tc.args as any).text}` }],
              max_tokens: 200,
            }
          );
          return (r as any).response as string;
        }
        if (tc.tool === "web_search") {
          return `Search results for "${(tc.args as any).query}": Found relevant articles.`;
        }
        if (tc.tool === "generate_image") {
          return `[Image generated for: "${(tc.args as any).prompt}"]`;
        }
        if (tc.tool === "deploy_worker") {
          return `Successfully deployed worker "${(tc.args as any).name}".`;
        }
        return "Tool executed successfully.";
      });

      fullContent += ` **${tc.tool}**: ${result}\n`;
    }

    // Step 3: Final response
    if (!fullContent) {
      await this.status(sessionId, "Generating response...");
      const finalMsg = await this.env.AI.run(
        "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        { messages: this.messages, max_tokens: 1000 }
      );
      fullContent = (finalMsg as any).response as string;
    }

    await this.status(sessionId, "Active");
    return Response.json({ role: "assistant", content: fullContent });
  }

  private async governed(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
    execute: () => Promise<string>
  ): Promise<string> {
    const sessionRaw = await this.env.SESSIONS.get(sessionId);
    if (!sessionRaw) return `Error: session ${sessionId} not found`;
    const session = JSON.parse(sessionRaw) as SessionMeta;

    const vault = getVault(this.env);
    const sessions = await vault.getAllSessions();
    const liveSession = sessions.find((s: any) => s.sessionId === sessionId);
    const sessionTotal = liveSession?.totalSpentUSD || 0;

    const historyRaw = await this.env.SESSIONS.get(`${sessionId}:history`);
    const recentCalls = historyRaw ? JSON.parse(historyRaw) : [];

    const toolCall: ToolCall = {
      id: `call_${Math.random().toString(36).slice(2, 9)}`,
      agentId: "chat-agent",
      sessionId,
      toolName,
      toolArgs: args,
      estimatedCostUSD: estimateCost(toolName),
      timestamp: Date.now(),
    };

    const verdict = await runGovernor(
      this.env, toolCall, sessionTotal, recentCalls, session.goal
    );

    if (!verdict.approved) {
      return `🚫 Blocked by Vanguard: ${verdict.reason}`;
    }

    let finalReason = verdict.reason;

    const wouldExceedSoft = sessionTotal + verdict.estimatedCostUSD > session.softLimitUSD;

    if (wouldExceedSoft) {
      await vault.pauseSession(sessionId);

      await this.env.SESSIONS.put(
        `${sessionId}:pending`,
        JSON.stringify({ sessionId, toolCall, verdict, sessionTotal, agentGoal: session.goal }),
        { expirationTtl: 3600 }
      );

      const approved = await this.pollForApproval(sessionId);
      if (!approved) return "🚫 Denial: User rejected the budget increase.";

      finalReason = `Approved by human via dashboard`;
      await vault.resumeSession(sessionId);
    }

    await vault.recordToolCall({
      id: toolCall.id,
      sessionId,
      toolName,
      costUSD: verdict.estimatedCostUSD,
      approved: true,
      verdict: finalReason,
      timestamp: Date.now(),
    });

    return await execute();
  }

  private async pollForApproval(sessionId: string): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
      const approvalRaw = await this.env.SESSIONS.get(`${sessionId}:approval`);
      if (approvalRaw) {
        const { approved } = JSON.parse(approvalRaw);
        await this.env.SESSIONS.delete(`${sessionId}:approval`);
        return approved;
      }
      await new Promise(r => setTimeout(r, 10000));
    }
    return false;
  }
}
