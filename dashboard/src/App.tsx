import { useState, useEffect, useCallback } from "react";
import {
  fetchSessions,
  fetchLedger,
  submitApproval,
  fetchPendingVoice,
} from "./api";
import type { SessionSummary, LedgerEntry } from "./types";
import { ChatTab } from "./ChatTab";
import "./App.css";

// ─── Status Badge ──────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: SessionSummary["status"] }) {
  return (
    <span className={`vg-badge vg-badge--${status}`}>
      {status}
    </span>
  );
}

// ─── Voice Approval Panel ──────────────────────────────────────────────────
function VoiceApprovalPanel({
  sessionId,
  onDecision,
}: {
  sessionId: string;
  onDecision: () => void;
}) {
  const [briefing, setBriefing] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  const [status, setStatus] = useState<"idle" | "speaking" | "listening" | "done">("idle");

  useEffect(() => {
    fetchPendingVoice(sessionId).then((data) => {
      if (data?.briefing) setBriefing(data.briefing);
    });
  }, [sessionId]);

  const startVoiceFlow = useCallback(async () => {
    if (!briefing) return;
    setStatus("speaking");

    const SpeechRecognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert("Speech recognition not supported. Use Chrome.");
      setStatus("idle");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.continuous = true;
    recognition.interimResults = false;

    recognition.onresult = async (event: any) => {
      const heard = event.results[event.results.length - 1][0].transcript
        .toLowerCase()
        .trim();
      setTranscript(heard);

      const words = heard.split(/\s+/);

      const approved =
        words.includes("approve") ||
        words.includes("approved") ||
        words.includes("yes") ||
        words.includes("confirm") ||
        words.includes("allow");

      const denied =
        words.includes("deny") ||
        words.includes("denied") ||
        words.includes("no") ||
        words.includes("nope") ||
        words.includes("block") ||
        words.includes("stop") ||
        words.includes("reject") ||
        words.includes("cancel");

      if (denied) {
        window.speechSynthesis.cancel();
        recognition.stop();
        setStatus("speaking");
        window.speechSynthesis.speak(
          new SpeechSynthesisUtterance("Denied. Terminating the agent session.")
        );
        await submitApproval(sessionId, false);
        setStatus("done");
        setTimeout(onDecision, 1500);
        return;
      }

      if (approved) {
        window.speechSynthesis.cancel();
        recognition.stop();
        setStatus("speaking");
        window.speechSynthesis.speak(
          new SpeechSynthesisUtterance("Approved. Resuming the agent session.")
        );
        await submitApproval(sessionId, true);
        setStatus("done");
        setTimeout(onDecision, 1500);
      }
    };

    recognition.onerror = () => {
      setStatus("idle");
    };

    const utterance = new SpeechSynthesisUtterance(briefing);
    utterance.rate = 0.95;
    utterance.onend = () => {
      if (status !== "done") setStatus("listening");
    };

    recognition.start();
    window.speechSynthesis.speak(utterance);
  }, [briefing, sessionId, onDecision, status]);

  const voiceLabel =
    status === "speaking"
      ? "Speaking…"
      : status === "listening"
      ? "Listening…"
      : "Voice approval";

  return (
    <div className="vg-approval">
      <div className="vg-approval-head">
        <div className="vg-approval-dot" />
        <span className="vg-approval-title">Approval required</span>
      </div>
      {briefing && <p className="vg-approval-brief">{briefing}</p>}
      <div className="vg-approval-actions">
        <button
          className="vg-btn vg-btn--voice"
          onClick={startVoiceFlow}
          disabled={status === "speaking" || status === "listening"}
        >
          {status === "speaking" ? "⏸" : status === "listening" ? "●" : "◉"}{" "}
          {voiceLabel}
        </button>
        <button
          className="vg-btn vg-btn--approve"
          onClick={async () => {
            await submitApproval(sessionId, true);
            onDecision();
          }}
        >
          Approve
        </button>
        <button
          className="vg-btn vg-btn--deny"
          onClick={async () => {
            await submitApproval(sessionId, false);
            onDecision();
          }}
        >
          Deny
        </button>
      </div>
      {transcript && (
        <p className="vg-approval-heard">
          Heard: <span>"{transcript}"</span>
        </p>
      )}
    </div>
  );
}

// ─── Ledger Table ──────────────────────────────────────────────────────────
function LedgerTable({ entries }: { entries: LedgerEntry[] }) {
  if (entries.length === 0) {
    return <p className="vg-ledger-empty">No entries yet.</p>;
  }
  return (
    <table className="vg-table">
      <thead>
        <tr>
          <th>Tool</th>
          <th>Cost</th>
          <th>Decision</th>
          <th>Reason</th>
          <th>Time</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td className="vg-td-tool">{e.toolName}</td>
            <td className="vg-td-cost">${e.costUSD.toFixed(4)}</td>
            <td>
              <span className={`vg-decision ${e.approved ? "vg-decision--ok" : "vg-decision--no"}`}>
                {e.approved ? "Approved" : "Blocked"}
              </span>
            </td>
            <td className="vg-td-verdict" title={e.verdict}>{e.verdict}</td>
            <td className="vg-td-time">{new Date(e.timestamp).toLocaleTimeString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ─── Session Card ──────────────────────────────────────────────────────────
function SessionCard({ session, onUpdate }: {
  session: SessionSummary;
  onUpdate: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [loadingLedger, setLoadingLedger] = useState(false);

  const loadLedger = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setLoadingLedger(true);
    const data = await fetchLedger(session.sessionId);
    setLedger(data);
    setLoadingLedger(false);
    setExpanded(true);
  };

  const softLimit = session.softLimitUSD ?? 0.5;
  const spendPct = Math.min((session.totalSpentUSD / softLimit) * 100, 100);
  const barMod = spendPct < 60 ? "low" : spendPct < 90 ? "mid" : "high";

  return (
    <div className="vg-card">
      <div className="vg-card-head">
        <div>
          <span className="vg-card-id">{session.sessionId.slice(0, 20)}…</span>
          <span className="vg-card-agent">{session.agentId}</span>
        </div>
        <StatusBadge status={session.status} />
      </div>

      <div className="vg-spend">
        <div className="vg-spend-meta">
          <span className="vg-spend-amt">${session.totalSpentUSD.toFixed(4)}</span>
          <span>
            {session.totalCalls} calls · {session.blockedCalls} blocked ·{" "}
            soft ${(session.softLimitUSD ?? 0.5).toFixed(2)} / hard ${(session.hardLimitUSD ?? 10).toFixed(2)}
          </span>
        </div>
        <div className="vg-bar-track">
          <div
            className={`vg-bar-fill vg-bar-fill--${barMod}`}
            style={{ width: `${spendPct}%` }}
          />
        </div>
      </div>

      {session.status === "paused" && (
        <VoiceApprovalPanel sessionId={session.sessionId} onDecision={onUpdate} />
      )}

      <button className="vg-ledger-btn" onClick={loadLedger}>
        <span className={`vg-chevron ${expanded ? "vg-chevron--open" : ""}`}>▼</span>
        {loadingLedger ? "Loading…" : expanded ? "Hide ledger" : "Show ledger"}
      </button>

      {expanded && (
        <div className="vg-ledger">
          <LedgerTable entries={ledger} />
        </div>
      )}
    </div>
  );
}

// ─── Dashboard Tab ─────────────────────────────────────────────────────────
function DashboardTab() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(Date.now());

  const load = useCallback(async () => {
    const data = await fetchSessions();
    setSessions(data);
    setLoading(false);
    setLastRefresh(Date.now());
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 5000);
    return () => clearInterval(interval);
  }, [load]);

  const totalSpent = sessions.reduce((s, sess) => s + sess.totalSpentUSD, 0);
  const activeSessions = sessions.filter((s) => s.status === "active").length;
  const pendingApprovals = sessions.filter((s) => s.status === "paused").length;

  return (
    <>
      <div className="vg-refresh-row">
        <span className="vg-refresh-label">Last refresh</span>
        <span className="vg-ts">{new Date(lastRefresh).toLocaleTimeString()}</span>
      </div>

      <div className="vg-stats">
        <div className="vg-stat">
          <p className="vg-stat-label">Total spent</p>
          <p className="vg-stat-value">${totalSpent.toFixed(4)}</p>
        </div>
        <div className="vg-stat">
          <p className="vg-stat-label">Active sessions</p>
          <p className="vg-stat-value">{activeSessions}</p>
        </div>
        <div className={`vg-stat ${pendingApprovals > 0 ? "vg-stat--warn" : ""}`}>
          <p className="vg-stat-label">Pending approvals</p>
          <p className={`vg-stat-value ${pendingApprovals > 0 ? "vg-stat-value--warn" : ""}`}>
            {pendingApprovals}
          </p>
        </div>
      </div>

      <div className="vg-section-head">
        <span className="vg-section-label">Sessions</span>
        <div className="vg-section-rule" />
      </div>

      {loading ? (
        <p className="vg-loading">Loading sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="vg-empty">No sessions yet. Use the Chat Agent tab to start one.</p>
      ) : (
        <div className="vg-sessions">
          {sessions.map((s) => (
            <SessionCard key={s.sessionId} session={s} onUpdate={load} />
          ))}
        </div>
      )}
    </>
  );
}

// ─── Main App ──────────────────────────────────────────────────────────────
export default function App() {
  const [activeTab, setActiveTab] = useState<"dashboard" | "chat">("dashboard");

  return (
    <div className="vg">
      <header className="vg-header">
        <div className="vg-header-inner">
          <div className="vg-logo">
            <div className="vg-logo-mark">V</div>
            <span className="vg-logo-name">Vanguard</span>
          </div>
          <div className="vg-header-right">
            {/* Tab switcher */}
            {/* <nav className="vg-tabs">
              <button
                className={`vg-tab ${activeTab === "dashboard" ? "vg-tab--active" : ""}`}
                onClick={() => setActiveTab("dashboard")}
              >
                Dashboard
              </button>
              <button
                className={`vg-tab ${activeTab === "chat" ? "vg-tab--active" : ""}`}
                onClick={() => setActiveTab("chat")}
              >
                Chat Agent
              </button>
            </nav> */}
            <div className="vg-live">
              <div className="vg-live-dot" />
              Live
            </div>
          </div>
        </div>
      </header>

      <main className="vg-main">
        {activeTab === "dashboard" ? <DashboardTab /> : <ChatTab />}
      </main>
    </div>
  );
}