// Points to your local Worker during dev
// Will be replaced with the deployed Worker URL for production
// export const API_BASE = "http://localhost:8787";
export const API_BASE = "https://cf-ai-vanguard.sbshetty.workers.dev";

export async function fetchSessions() {
  const res = await fetch(`${API_BASE}/dashboard/sessions`);
  return res.json();
}

export async function fetchLedger(sessionId: string) {
  const res = await fetch(`${API_BASE}/dashboard/ledger/${sessionId}`);
  return res.json();
}

export async function submitApproval(sessionId: string, approved: boolean) {
  const res = await fetch(`${API_BASE}/approve/${sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved }),
  });
  return res.json();
}

export async function fetchPendingVoice(sessionId: string) {
  const res = await fetch(`${API_BASE}/voice/pending/${sessionId}`);
  if (!res.ok) return null;
  return res.json();
}

export async function startChatSession(
  softLimitUSD: number,
  hardLimitUSD: number,
  goal: string
) {
  const res = await fetch(`${API_BASE}/chat/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ softLimitUSD, hardLimitUSD, goal }),
  });

  if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`Failed to start session (${res.status}): ${errorText}`);
  }

  return res.json() as Promise<{ sessionId: string }>;
}