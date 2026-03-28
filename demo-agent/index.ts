import fetch from "node-fetch";

// const BASE_URL = "http://localhost:8787";
const BASE_URL = "https://cf-ai-vanguard.sbshetty.workers.dev";

// ─── Helper: sleep ─────────────────────────────────────────────────────────
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ─── Helper: call a tool through Vanguard ──────────────────────────────────
async function callTool(
  sessionId: string,
  toolName: string,
  toolArgs: Record<string, unknown>
): Promise<boolean> {
  const res = await fetch(`${BASE_URL}/tool/call`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Session-ID": sessionId,
    },
    body: JSON.stringify({ toolName, toolArgs }),
  });

  const data = await res.json() as any;

  if (data.pending || res.status === 202) {
    console.log(`⏳ [${toolName}] Session paused — waiting for approval...`);
    console.log("   Open dashboard and approve/deny to continue.\n");

    // Poll until session is no longer paused
    const approved = await pollForApproval(sessionId);
    if (approved) {
      console.log("✅ Approved! Continuing agent...\n");
      return true;
    } else {
      console.log("🛑 Denied. Session terminated.\n");
      return false;
    }
  }

  if (res.status === 402) {
    console.log("\n🛑 Hard limit reached. Session terminated.");
    return false;
  }

  const icon = data.approved ? "✅" : "🚫";
  console.log(
    `${icon} [${toolName}] ` +
    `cost=$${(data.estimatedCostUSD ?? 0).toFixed(4)} ` +
    `total=$${(data.sessionTotal ?? 0).toFixed(4)} ` +
    `| ${data.reason ?? ""}`
  );

  return data.approved;
}

async function pollForApproval(sessionId: string): Promise<boolean> {
  const MAX_WAIT = 5 * 60 * 1000; // 5 minutes
  const POLL_INTERVAL = 3000;
  const start = Date.now();

  while (Date.now() - start < MAX_WAIT) {
    await sleep(POLL_INTERVAL);

    const res = await fetch(`${BASE_URL}/dashboard/sessions`);
    const sessions = await res.json() as any[];
    const session = sessions.find((s: any) => s.sessionId === sessionId);

    if (!session) return false;
    if (session.status === "active") return true;
    if (session.status === "terminated") return false;

    process.stdout.write(".");
  }

  console.log("\nTimed out waiting for approval.");
  return false;
}

// ─── Scenario 1: Normal agent (stays under budget) ─────────────────────────
async function runNormalAgent(): Promise<void> {
  console.log("\n━━━ SCENARIO 1: Normal Agent ━━━\n");

  const res = await fetch(`${BASE_URL}/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agentId: "normal-agent-v1",
      goal: "Fetch and summarize 3 web pages about Cloudflare Workers",
      budgetUSD: 2.0,
    }),
  });

  const { sessionId } = await res.json() as { sessionId: string };
  console.log(`Session started: ${sessionId}\n`);

  // Reasonable calls that should all be approved
  await callTool(sessionId, "web_search", { query: "Cloudflare Workers tutorial" });
  await sleep(500);
  await callTool(sessionId, "web_scrape", { url: "https://developers.cloudflare.com" });
  await sleep(500);
  await callTool(sessionId, "kv_read", { key: "cache:summary" });
  await sleep(500);
  await callTool(sessionId, "kv_write", { key: "cache:summary", value: "..." });

  console.log("\n✅ Normal agent completed within budget.\n");
}

// ─── Scenario 2: Looping agent (gets caught) ───────────────────────────────
async function runLoopingAgent(): Promise<void> {
  console.log("\n━━━ SCENARIO 2: Looping Agent (watch it get caught) ━━━\n");

  const res = await fetch(`${BASE_URL}/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agentId: "buggy-agent-v2",
      goal: "Deploy a single Cloudflare Worker",
      budgetUSD: 10.0,
    }),
  });

  const { sessionId } = await res.json() as { sessionId: string };
  console.log(`Session started: ${sessionId}\n`);
  console.log("Simulating a buggy agent stuck in a deploy loop...\n");

  // This agent is stuck — it keeps calling workers_deploy repeatedly
  for (let i = 0; i < 10; i++) {
    await callTool(sessionId, "workers_deploy", {
      name: "my-worker",
      script: "export default { fetch: () => new Response('hello') }",
    });
    await sleep(300);
  }
}

// ─── Scenario 3: Expensive agent (triggers approval flow) ──────────────────
async function runExpensiveAgent(): Promise<void> {
  console.log("\n━━━ SCENARIO 3: Expensive Agent (triggers approval) ━━━\n");

  const res = await fetch(`${BASE_URL}/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agentId: "expensive-agent-v3",
      goal: "Generate product images and summarize them using AI",
      budgetUSD: 10.0,
    }),
  });

  const { sessionId } = await res.json() as { sessionId: string };
  console.log(`Session started: ${sessionId}\n`);

  await callTool(sessionId, "web_search", { query: "product photography tips" });
  await sleep(400);

  const canContinue = await callTool(sessionId, "llm_completion", { prompt: "Describe a product" });
  if (!canContinue) return;

  console.log("\n💸 Now requesting expensive operations...\n");
  await callTool(sessionId, "image_generation", { prompt: "Professional product photo" });
  await sleep(400);
  await callTool(sessionId, "image_generation", { prompt: "Product on white background" });
  await sleep(400);
  await callTool(sessionId, "image_generation", { prompt: "Lifestyle product shot" });

  console.log("\n✅ Expensive agent completed.");
}

// ─── Main: run all 3 scenarios ─────────────────────────────────────────────
async function main(): Promise<void> {
  const scenario = process.argv[2] ?? "all";

  if (scenario === "1" || scenario === "normal") {
    await runNormalAgent();
  } else if (scenario === "2" || scenario === "loop") {
    await runLoopingAgent();
  } else if (scenario === "3" || scenario === "expensive") {
    await runExpensiveAgent();
  } else {
    await runNormalAgent();
    await sleep(1000);
    await runLoopingAgent();
  }
}

main().catch(console.error);