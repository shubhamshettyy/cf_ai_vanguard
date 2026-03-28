import { useState, useRef, useEffect } from "react";
import { API_BASE, startChatSession } from "./api";
// Assuming you have Lucide icons installed, if not you can replace with emojis
import { Send, Bot, User, ShieldCheck, Terminal, Sparkles } from "lucide-react";

export function ChatTab() {
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [softLimit, setSoftLimit] = useState("0.05");
    const [hardLimit, setHardLimit] = useState("2.00");
    const [goal, setGoal] = useState("Help the user with research, analysis, and content generation");
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const bottomRef = useRef<HTMLDivElement>(null);

    const [messages, setMessages] = useState<Array<{ id: string; role: string; content: string }>>([]);
    const [input, setInput] = useState("");
    const [isLoading, setIsLoading] = useState(false);
    const [sessionState, setSessionState] = useState<{ status: string; currentStep: string; lastPlanRaw: string }>({
        status: "active",
        currentStep: "Thinking...",
        lastPlanRaw: ""
    });

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setInput(e.target.value);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!input.trim() || !sessionId) return;

        const userMsg = { id: Date.now().toString(), role: "user", content: input };
        setMessages(prev => [...prev, userMsg]);
        setInput("");
        setIsLoading(true);

        try {
            const res = await fetch(`${API_BASE}/agents/VanguardChatAgent/${sessionId}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    messages: [...messages, userMsg].map(m => ({ role: m.role, content: m.content })),
                }),
            });
            const data = await res.json() as { role: string; content: string };
            setMessages(prev => [...prev, { id: Date.now().toString(), role: data.role, content: data.content }]);
        } catch (err) {
            setMessages(prev => [...prev, { id: Date.now().toString(), role: "assistant", content: "Error contacting agent." }]);
        } finally {
            setIsLoading(false);
            setSessionState({ status: "active", currentStep: "", lastPlanRaw: "" });
        }
    };

    // Poll for status while waiting for agent response
    useEffect(() => {
        if (!isLoading || !sessionId) return;
        
        const interval = setInterval(async () => {
            try {
                const res = await fetch(`${API_BASE}/session/status/${sessionId}`);
                if (!res.ok) return;
                const data = await res.json() as { status: string; currentStep: string; lastPlanRaw: string };
                if (data.status) setSessionState(data);
            } catch (err) {
                console.error("Status check failed:", err);
            }
        }, 1500);

        return () => clearInterval(interval);
    }, [isLoading, sessionId]);

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, isLoading]);

    const startSession = async () => {
        setStarting(true);
        setError(null);
        try {
            const { sessionId: id } = await startChatSession(
                parseFloat(softLimit),
                parseFloat(hardLimit),
                goal
            );
            setSessionId(id);
        } catch (err: any) {
            console.error("Session start failure:", err);
            setError(err.message || "Failed to start secure session. Check console for details.");
        } finally {
            setStarting(false);
        }
    };

    // --- SETUP SCREEN ---
    if (!sessionId) {
        return (
            <div className="flex items-center justify-center min-h-[80vh] p-4">
                <div className="w-full max-w-md bg-white rounded-2xl border border-gray-200 shadow-xl overflow-hidden">
                    <div className="bg-gray-900 p-6 text-white">
                        <div className="flex items-center gap-3 mb-2">
                            <ShieldCheck className="w-6 h-6 text-blue-400" />
                            <h2 className="text-xl font-bold">Vanguard Governance</h2>
                        </div>
                        <p className="text-gray-400 text-sm">Configure your governed session limits and objectives.</p>
                    </div>
                    
                    <div className="p-6 space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Soft Limit (USD)</label>
                                <input
                                    type="number"
                                    value={softLimit}
                                    onChange={e => setSoftLimit(e.target.value)}
                                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                />
                            </div>
                            <div>
                                <label className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Hard Limit (USD)</label>
                                <input
                                    type="number"
                                    value={hardLimit}
                                    onChange={e => setHardLimit(e.target.value)}
                                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                                />
                            </div>
                        </div>
                        <div>
                            <label className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">Primary Goal</label>
                            <textarea
                                value={goal}
                                onChange={e => setGoal(e.target.value)}
                                rows={3}
                                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                            />
                        </div>

                        {error && (
                            <div className="p-3 bg-red-50 border border-red-100 rounded-xl text-xs text-red-600 font-medium">
                                ⚠️ {error}
                            </div>
                        )}

                        <button
                            onClick={startSession}
                            disabled={starting}
                            className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-xl font-semibold transition-all disabled:opacity-50 flex items-center justify-center gap-2"
                        >
                            {starting ? "Initializing..." : "Start Secure Session"}
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // --- MAIN CHAT INTERFACE ---
    return (
        <div className="max-w-4xl mx-auto flex flex-col h-[calc(100vh-120px)] bg-white border border-gray-200 rounded-2xl shadow-2xl overflow-hidden mt-4">
            {/* Chat Header */}
            <div className="px-6 py-4 border-b border-gray-100 bg-white flex items-center justify-between">
                <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center">
                        <Bot className="w-6 h-6 text-blue-600" />
                    </div>
                    <div>
                        <h3 className="font-bold text-gray-900 leading-none">Vanguard Agent</h3>
                        <p className="text-[11px] text-gray-500 mt-1 flex items-center gap-1 font-mono">
                            <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                            {sessionId.slice(0, 8)}... · ${softLimit}/${hardLimit}
                        </p>
                    </div>
                </div>
                <div className="flex gap-2">
                    <div className="px-3 py-1 bg-gray-100 rounded-full text-[10px] font-bold text-gray-500 uppercase tracking-tighter">
                        Governed Mode
                    </div>
                </div>
            </div>

            {/* Messages Area */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-gray-50/50">
                {messages.length === 0 && (
                    <div className="h-full flex flex-col items-center justify-center text-center space-y-4">
                        <div className="p-4 bg-white rounded-2xl shadow-sm border border-gray-100">
                           <Sparkles className="w-8 h-8 text-blue-500 mx-auto mb-2" />
                           <p className="text-gray-600 font-medium">Ready to assist. How can I help today?</p>
                        </div>
                        <div className="grid grid-cols-2 gap-2 max-w-md">
                            {["Research trends", "Generate images", "Write report"].map(s => (
                                <button 
                                    key={s}
                                    onClick={() => setInput(s)}
                                    className="text-xs p-2 bg-white border border-gray-200 rounded-lg hover:border-blue-300 transition-colors text-gray-500"
                                >
                                    {s}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {messages.map((m) => (
                    <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                        <div className={`flex gap-3 max-w-[80%] ${m.role === "user" ? "flex-row-reverse" : "flex-row"}`}>
                            {/* Avatar Mini */}
                            <div className={`w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center ${
                                m.role === "user" ? "bg-gray-800" : "bg-blue-600"
                            }`}>
                                {m.role === "user" ? <User className="w-4 h-4 text-white" /> : <Bot className="w-4 h-4 text-white" />}
                            </div>
                            
                            {/* Bubble */}
                            <div className={`px-4 py-3 rounded-2xl shadow-sm text-sm leading-relaxed ${
                                m.role === "user" 
                                    ? "bg-gray-900 text-white rounded-tr-none" 
                                    : "bg-white border border-gray-200 text-gray-800 rounded-tl-none"
                            }`}>
                                {m.content}
                            </div>
                        </div>
                    </div>
                ))}

                {sessionState.status === "paused" && (
                    <div className="flex justify-start">
                        <div className="bg-amber-50 border border-amber-200 px-4 py-3 rounded-2xl flex items-center gap-3">
                            <ShieldCheck className="w-5 h-5 text-amber-600 animate-pulse" />
                            <div className="text-xs text-amber-800 font-medium">
                                <span className="font-bold">⚠️ VANGUARD: Budget limit reached.</span><br/>
                                Session paused for manual approval in Dashboard.
                            </div>
                        </div>
                    </div>
                )}

                {isLoading && (
                    <div className="flex justify-start">
                        <div className="flex flex-col gap-2 w-full max-w-[80%]">
                            <div className="flex gap-3 items-center">
                                <div className={`w-8 h-8 rounded-full flex items-center justify-center animate-pulse ${
                                    sessionState.status === "paused" ? "bg-amber-600" : "bg-blue-600"
                                }`}>
                                    <Terminal className="w-4 h-4 text-white" />
                                </div>
                                <div className="flex gap-1">
                                    <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce [animation-delay:-0.3s]"></span>
                                    <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce [animation-delay:-0.15s]"></span>
                                    <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce"></span>
                                </div>
                                <div className="flex flex-col">
                                    <span className={`text-[9px] font-bold uppercase tracking-widest ml-2 leading-none mb-1 ${
                                        sessionState.status === "paused" ? "text-amber-600" : "text-blue-500"
                                    }`}>
                                        {sessionState.status === "paused" ? "Waiting for Approval..." : "Governance Active"}
                                    </span>
                                    <span className="text-[11px] text-gray-400 ml-2 font-medium italic">
                                        {sessionState.currentStep}
                                    </span>
                                </div>
                            </div>
                            
                            {/* Debug HUD */}
                            {sessionState.lastPlanRaw && (
                                <div className="ml-11 p-3 bg-gray-900 border border-gray-800 rounded-xl text-[10px] text-emerald-400 font-mono overflow-auto max-h-32 opacity-80 backdrop-blur-sm">
                                    <div className="text-[8px] uppercase tracking-widest text-gray-500 mb-2 border-b border-gray-800 pb-1">Vanguard Internal Plan</div>
                                    <pre className="whitespace-pre-wrap">{sessionState.lastPlanRaw}</pre>
                                </div>
                            )}
                        </div>
                    </div>
                )}
                <div ref={bottomRef} />
            </div>

            {/* Input Bar */}
            <div className="p-4 bg-white border-t border-gray-100">
                <form onSubmit={handleSubmit} className="relative flex items-center">
                    <input
                        value={input}
                        onChange={handleInputChange}
                        placeholder="Type your request..."
                        className="w-full bg-gray-100 border-none rounded-2xl pl-4 pr-12 py-3.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                    />
                    <button
                        type="submit"
                        disabled={isLoading || !input.trim()}
                        className="absolute right-2 p-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-30 disabled:hover:bg-blue-600 transition-colors shadow-md"
                    >
                        <Send className="w-4 h-4" />
                    </button>
                </form>
                <p className="text-[10px] text-gray-400 text-center mt-2">
                    Vanguard monitors tool calls for budget compliance.
                </p>
            </div>
        </div>
    );
}