import { WorkflowEntrypoint, WorkflowStep, WorkflowEvent } from "cloudflare:workers";
import type { Env, ToolCall, GovernorVerdict } from "./types";
import type { VaultDOv2 } from "./vault";

export interface ApprovalParams {
  sessionId: string;
  toolCall: ToolCall;
  verdict: GovernorVerdict;
  sessionTotal: number;
  agentGoal: string;
}

export class ApprovalWorkflow extends WorkflowEntrypoint<Env, ApprovalParams> {
  async run(event: WorkflowEvent<ApprovalParams>, step: WorkflowStep): Promise<void> {
    const { sessionId, toolCall, verdict, sessionTotal, agentGoal } = event.payload;

    // ─────────────────────────────────────────────
    // STEP 1: Log the pending approval to console
    // In production this would send to an observability service
    // ─────────────────────────────────────────────
    await step.do("log-pending", async () => {
      console.log(JSON.stringify({
        event: "APPROVAL_REQUIRED",
        sessionId,
        toolName: toolCall.toolName,
        estimatedCost: verdict.estimatedCostUSD,
        sessionTotal,
        agentGoal,
        timestamp: Date.now(),
      }));
    });

    // ─────────────────────────────────────────────
    // STEP 2: Write the pending approval into KV
    // so the dashboard can show it and the voice
    // interface can read it
    // ─────────────────────────────────────────────
    await step.do("write-pending-to-kv", async () => {
      await this.env.SESSIONS.put(
        `${sessionId}:pending`,
        JSON.stringify({
          sessionId,
          toolCall,
          verdict,
          sessionTotal,
          agentGoal,
          requestedAt: Date.now(),
        }),
        { expirationTtl: 86400 }
      );
    });

    // ─────────────────────────────────────────────
    // STEP 3: Wait for human approval (up to 24hr)
    // The voice interface or dashboard will call
    // POST /approve/:sessionId which writes to KV.
    // We poll KV every 10 seconds to check.
    // ─────────────────────────────────────────────
    const approved = await step.do("wait-for-approval", async () => {
      const TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24 hours
      const POLL_INTERVAL_MS = 10_000;         // 10 seconds
      const startedAt = Date.now();

      while (Date.now() - startedAt < TIMEOUT_MS) {
        const approvalRaw = await this.env.SESSIONS.get(`${sessionId}:approval`);

        if (approvalRaw) {
          const approval = JSON.parse(approvalRaw) as {
            approved: boolean;
            timestamp: number;
          };

          // Clean up the approval key
          await this.env.SESSIONS.delete(`${sessionId}:approval`);
          await this.env.SESSIONS.delete(`${sessionId}:pending`);

          return approval.approved;
        }

        // Wait before polling again
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      }

      // Timed out with no response → auto-deny
      console.log(`Approval timeout for session ${sessionId} — auto-denying`);
      return false;
    });

    // ─────────────────────────────────────────────
    // STEP 4: Apply the decision to the Vault
    // ─────────────────────────────────────────────
    await step.do("apply-decision", async () => {
      const vaultId = this.env.VAULT.idFromName("global-vault");
      const vault = this.env.VAULT.get(vaultId) as DurableObjectStub<VaultDOv2>;;

      if (approved) {
        // Resume session and record as approved
        await vault.resumeSession(sessionId);
        await vault.recordToolCall({
          id: toolCall.id,
          sessionId,
          toolName: toolCall.toolName,
          costUSD: verdict.estimatedCostUSD,
          approved: true,
          verdict: "APPROVED_VIA_HUMAN",
          timestamp: Date.now(),
        });
      } else {
        // Terminate session and record as denied
        await vault.terminateSession(sessionId);
        await vault.recordToolCall({
          id: toolCall.id,
          sessionId,
          toolName: toolCall.toolName,
          costUSD: 0,
          approved: false,
          verdict: "DENIED_VIA_HUMAN",
          timestamp: Date.now(),
        });
      }
    });

    // ─────────────────────────────────────────────
    // STEP 5: Log final outcome
    // ─────────────────────────────────────────────
    await step.do("log-outcome", async () => {
      console.log(JSON.stringify({
        event: approved ? "APPROVAL_GRANTED" : "APPROVAL_DENIED",
        sessionId,
        toolName: toolCall.toolName,
        timestamp: Date.now(),
      }));
    });
  }
}