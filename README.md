# 🛡️ Vanguard: AI Governance for Cloudflare Workers

Vanguard is a stateful, cost-aware governance layer for autonomous AI agents built on the Cloudflare ecosystem. It intercepts agent tool calls, evaluates financial and operational risks using **Llama 3.3**, and enforces budget thresholds via **Cloudflare Workflows** and a voice-enabled human-in-the-loop dashboard.

> [!IMPORTANT]
> This repository is a submission for the **Cloudflare Internship 2026**.
> **Project Name**: Vanguard (cf_ai_vanguard)
> **Key Tech**: Workers AI, Workflows, Durable Objects (SQLite), Pages, KV.

---

## 🏗️ Architecture Overview

Vanguard acts as a "Trust Execution Environment" (TEE) for agents. Instead of allowing agents to call tools directly, they request permissions from the **Vanguard Governor**.

```mermaid
graph TD
    User([User]) <--> Dashboard[React Dashboard - Cloudflare Pages]
    Dashboard <--> Worker[Vanguard Worker API]
    
    subgraph Core Engine
        Worker <--> AgentDO[Vanguard Chat Agent - Durable Object]
        AgentDO <--> Governor[Vanguard Governor - LLC Reasoning]
        Governor <--> Vault[Vault - Durable Object + SQLite Ledger]
    end
    
    subgraph Cloudflare Services
        Governor --> AI["Workers AI (Llama 3.3 70B)"]
        Vault --> Workflow["Approval Workflow (Stateful Pause)"]
        Vault --> KV[SESSIONS KV]
    end
    
    subgraph External
        AgentDO --> Tools[Tools: Web Search, Image Gen, Worker Deploy]
    end
```

---

## 🛠️ Cloudflare Component Justification

Every part of Vanguard is built to leverage the strengths of the Cloudflare developer platform:

### 1. LLM: Llama 3.3 on Workers AI
We use `@cf/meta/llama-3.3-70b-instruct-fp8-fast` for two critical roles:
- **The Agent**: Formulates multi-step plans and tool calls based on user goals.
- **The Governor**: A secondary "critic" LLM that analyzes the cost and intent of every tool call to prevent loops or budget blowouts.

### 2. Workflow & Coordination: Cloudflare Workflows
When an agent hits a "Soft Limit" (e.g., $0.05 spend), a **Cloudflare Workflow** is triggered. It:
- Pauses the agent's Durable Object state.
- Generates a voice-optimized briefing.
- Waits (durably) for human approval before resuming or terminating the session.

### 3. State & Memory: Durable Objects + SQLite
- **Session Ledger**: Every tool call, its cost, and the Governor's verdict are stored in a **Durable Object with SQLite**. This provides a permanent, queryable audit log.
- **Agent Context**: Durable Objects maintain the chat history and active execution state, allowing long-running tasks to persist across cold starts.

### 4. User Input: Pages & Cloudflare Realtime (Voice)
- **Dashboard**: A modern React-based workspace hosted on **Cloudflare Pages**.
- **Voice Interface**: Implements a "hands-free" approval flow. The dashboard uses the **Web Speech API** to read briefings aloud and listen for commands like *"Approve"* or *"Deny"*.

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/)
- A Cloudflare Account (with Workers AI access)

### Local Development

1. **Clone and Install**
   ```bash
   git clone https://github.com/your-username/cf_ai_vanguard.git
   npm install
   ```

2. **Setup KV & Durable Objects**
   The project uses SQLite-backed Durable Objects. Ensure your `wrangler.toml` is configured (migrations are included).

3. **Run the Worker (Backend)**
   ```bash
   npx wrangler dev
   ```

4. **Run the Dashboard (Frontend)**
   ```bash
   cd dashboard
   npm install
   npm run dev
   ```
   Open `http://localhost:5173` to start a governed session.

---

## 📸 Screenshots & Demo

### 1. The Governance Dashboard
The centralized control center for all agent sessions, showing real-time budget tracking and tool call history.
![The Governance Dashboard](images/ss1.png)

### 2. Live Agent Interaction
The chat interface where users interact with governed agents and receive real-time feedback on audit decisions.
![Live Agent Interaction](images/ss2.png)

### 3. Voice Approval Interface
The innovative "Hands-Free" approval flow that triggers when soft limits are exceeded, requiring human confirmation via voice.
![Voice Approval Flow](images/ss3.png)

### 4. Detailed Audit Ledger
A deep-dive into every tool call, its cost, risk score, and the reason for the Governor's decision (backed by SQLite).
![Detailed Audit Ledger](images/ss4.png)

---

## 📦 Deployment

Vanguard is designed to be deployed entirely on Cloudflare:

1. **Deploy the Worker**:
   ```bash
   npx wrangler deploy
   ```

2. **Deploy the Dashboard**:
   ```bash
   cd dashboard
   npm run build
   npx wrangler pages deploy dist --project-name vanguard-dashboard
   ```

3. **Initialize KV**:
   Ensure you create a KV namespace named `SESSIONS` and update the `id` in `wrangler.toml`.

---

## 📄 Documentation Indices
- [PROMPTS.md](file:///d:/Shubham/Build/cf_ai_vanguard/PROMPTS.md): Full log of AI system prompts.
- `src/types.ts`: Detailed data structures for the Governance layer.

*Created with ❤️ for the Cloudflare Summer 2026 Internship.*
