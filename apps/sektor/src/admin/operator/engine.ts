import { runFlow } from "./run-flow";
import {
  OPERATOR_LOOP_LIMIT, buildOperatorSystemPrompt, renderContextBlock, classifyOperatorCall, deriveAgentFocusTarget, evaluateOperatorPermission, isOperatorTool, nextOperatorMode, readOperatorPlan,
  type AgentFocusTarget, type InspectResultMessage, type OperatorMessage, type OperatorMode, type OperatorPlan, type OperatorSession, type OperatorStreamEvent,
  type OperatorToolCall, type PolicyContext, type RepoConfigStatus,
} from "@sektor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";

export type ApprovalChoice = "approve" | "approve_auto" | "reject";
export interface PendingApproval { call: OperatorToolCall; reason: string; risk: string; focus: AgentFocusTarget }
export interface PlanStep { text: string; done: boolean }
/** A message in the stream, with the turn it belongs to and whether that turn was rewound. */
export type StreamMessage = OperatorMessage & {
  id: string; rewound?: boolean; pending?: boolean; diff?: { before: unknown; after: unknown } | null;
  /** Client-only: timing and the call a tool card ran, for the live cards. Never stored. */
  startedAt?: number; endedAt?: number; call?: OperatorToolCall;
};
export type PlanStatus = "pending" | "running" | "done" | "rejected";
export interface PlanState { callId: string; plan: OperatorPlan; status: PlanStatus; done: number[]; skipped: number[] }

export interface StageBridge {
  /** Runs preview_inspect in the browser: scroll the live preview or read its viewport. */
  scroll: (slug: string, sectionId: string) => void;
  inspect: (slug: string) => Promise<InspectResultMessage | null>;
}

const uid = () => crypto.randomUUID().slice(0, 12);
const now = () => new Date().toISOString();

/** Reads `event: x\ndata: {...}\n\n` frames from the proxy as they arrive. */
async function* readSse(response: Response, signal: AbortSignal): AsyncGenerator<OperatorStreamEvent> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf("\n\n");
    while (cut >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = frame.split("\n").find((line) => line.startsWith("data: "));
      if (data) {
        try { yield JSON.parse(data.slice(6)) as OperatorStreamEvent; } catch { /* a malformed frame is skipped */ }
      }
      cut = buffer.indexOf("\n\n");
    }
  }
}

/** Numbered lines in the assistant text become the plan checklist. */
export function planFrom(text: string): PlanStep[] {
  return [...text.matchAll(/^\s*(?:\d+[.)]|[-*]\s\[( |x)\])\s+(.+)$/gim)].slice(0, 12).map((m) => ({ text: m[2]!.trim(), done: m[1] === "x" }));
}

const touchedOf = (call: OperatorToolCall): string | null => {
  const a = call.args as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (call.name === "pages" || call.name === "sections") return `page:${str(a.slug) || "home"}`;
  if (call.name === "stock") return `stock:${str(a.sku)}`;
  if (call.name === "sectors") return `sector:${str(a.slug)}`;
  if (call.name === "blog") return `blog:${str(a.slug)}`;
  if (call.name === "site_config") return `config:${str(a.key) || str(a.action)}`;
  return null;
};

export interface OperatorState {
  session: OperatorSession | null;
  messages: StreamMessage[];
  running: boolean;
  paused: boolean;
  mode: OperatorMode;
  focus: AgentFocusTarget | null;
  approval: PendingApproval | null;
  usage: { input: number; output: number };
  error: string | null;
  plan: PlanState | null;
}

const MODE_KEY = "sektor.agent.mode";
const savedMode = (): OperatorMode => {
  const value = typeof localStorage === "undefined" ? null : localStorage.getItem(MODE_KEY);
  return value === "plan" || value === "auto" || value === "bypass" ? value : "auto";
};
const CLIENT_ONLY = new Set(["id", "pending", "diff", "startedAt", "endedAt", "call"]);

/** Rebuilds the plan card from a stored session: the last proposal, and whether a later turn approved it. */
function planOf(messages: StreamMessage[]): PlanState | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const call = messages[i]?.toolCalls?.find((c) => c.name === "plan");
    if (!call) continue;
    const later = messages.slice(i + 1).find((m) => m.role === "user");
    const status: PlanStatus = !later ? "pending" : /^approved/i.test(later.text) ? "done" : "rejected";
    return { callId: call.id, plan: readOperatorPlan(call.args), status, done: [], skipped: [] };
  }
  return null;
}

/**
 * The browser-orchestrated loop: stream one model turn through the proxy, run each tool call (after the permission
 * check), feed the results back, and repeat up to 12 steps before asking to continue. Every turn is one checkpoint.
 */
export function useOperator({ stage, profileId, model, locale, defaultLocale, branch, target }: { stage: StageBridge; profileId: string | null; model?: string | null; locale: string; defaultLocale: string; branch: string | null; target: string | null }) {
  const [state, setState] = useState<OperatorState>({ session: null, messages: [], running: false, paused: false, mode: savedMode(), focus: null, approval: null, usage: { input: 0, output: 0 }, error: null, plan: null });
  // `live` is the source of truth; every write goes through patch/setMessages so the loop never reads a stale render.
  const live = useRef(state);
  const abort = useRef<AbortController | null>(null);
  const approvalResolver = useRef<((choice: ApprovalChoice) => void) | null>(null);
  const repo = useRef<RepoConfigStatus | null>(null);
  const brief = useRef("");
  const turn = useRef<{ id: string; touched: Set<string>; steps: number; userText: string; context: string; tainted: boolean } | null>(null);
  const memIndex = useRef("");
  const code = useRef<boolean>(false);

  const patch = useCallback((change: Partial<OperatorState> | ((prev: OperatorState) => Partial<OperatorState>)) => {
    const prev = live.current;
    live.current = { ...prev, ...(typeof change === "function" ? change(prev) : change) };
    setState(live.current);
  }, []);
  const setMessages = useCallback((change: (prev: StreamMessage[]) => StreamMessage[]) => patch((prev) => ({ messages: change(prev.messages) })), [patch]);

  useEffect(() => {
    api("GET /api/repo/config").then((config) => { repo.current = config; }).catch(() => {});
    api("GET /api/agents/overview").then((overview) => { brief.current = overview.briefPreview; }).catch(() => {});
    api("GET /api/versions/connection").then((conn) => { code.current = conn.mode === "github"; }).catch(() => {});
    api("GET /api/memory/index").then((index) => { memIndex.current = index.text ?? ""; }).catch(() => {});
  }, []);

  const openSession = useCallback(async (id: string | null) => {
    abort.current?.abort();
    if (!id) { patch({ session: null, messages: [], paused: false, focus: null, error: null, plan: null }); return; }
    const session = await api("GET /api/operator/sessions/:id", { params: { id } });
    const messages = session.messages.map((m) => ({ ...m, id: uid() }));
    patch({ session, mode: session.mode === "manual" ? "auto" : session.mode, messages, paused: false, error: null, plan: planOf(messages) });
  }, [patch]);

  const persist = useCallback(async () => {
    const { session, messages, mode } = live.current;
    if (!session) return;
    const stored = messages.filter((m) => !m.pending).slice(-300).map((m) => Object.fromEntries(Object.entries(m).filter(([key]) => !CLIENT_ONLY.has(key))));
    await api("PUT /api/operator/sessions/:id", { params: { id: session.id }, body: { mode, messages: stored as unknown as Record<string, unknown>[], branch } }).catch(() => {});
  }, [branch]);

  const ensureSession = useCallback(async (title: string) => {
    if (live.current.session) return live.current.session;
    const session = await api("POST /api/operator/sessions", { body: { title: title.slice(0, 80) || "New session", mode: live.current.mode, locale, branch, ...(profileId ? { profileId } : {}) } });
    patch({ session });
    return session;
  }, [locale, branch, profileId, patch]);

  const policy = (): PolicyContext => ({ allowDirectMainCommit: repo.current?.allowDirectMainCommit ?? false, allowCorePathEdits: repo.current?.allowCorePathEdits ?? false, isCorePath: (path) => /^(packages\/|apps\/sektor\/src\/(server|admin)\/)/.test(path) });

  const askApproval = (pending: PendingApproval) => new Promise<ApprovalChoice>((resolve) => {
    approvalResolver.current = resolve;
    patch({ approval: pending });
  });
  const answerApproval = useCallback((choice: ApprovalChoice) => {
    approvalResolver.current?.(choice);
    approvalResolver.current = null;
    patch((prev) => ({ approval: null, ...(choice === "approve_auto" ? { mode: "auto" as const } : {}) }));
  }, [patch]);

  const runTool = async (call: OperatorToolCall, signal: AbortSignal): Promise<{ text: string; isError: boolean; focus: AgentFocusTarget; diff: StreamMessage["diff"] }> => {
    const reading = deriveAgentFocusTarget(call.name, call.args, "reading");
    patch({ focus: reading });
    const decision = evaluateOperatorPermission(live.current.mode, call, policy());
    if (decision.decision === "deny") return { text: `Not allowed: ${decision.reason}`, isError: true, focus: reading, diff: null };
    let approved = decision.decision === "allow";
    if (decision.decision === "ask") {
      const choice = await askApproval({ call, reason: decision.reason, risk: decision.risk, focus: reading });
      if (choice === "reject") return { text: "The user rejected this action. Ask what to do instead.", isError: true, focus: reading, diff: null };
      approved = true;
    }
    if (signal.aborted) return { text: "Stopped.", isError: true, focus: reading, diff: null };
    if (call.name === "plan") {
      const plan = readOperatorPlan(call.args);
      patch({ plan: { callId: call.id, plan, status: "pending", done: [], skipped: [] } });
      return { text: `Plan with ${plan.steps.length} steps shown to the user. Stop here and wait: they approve, change or reject it.`, isError: false, focus: deriveAgentFocusTarget(call.name, call.args, "applied"), diff: null };
    }
    if (call.name === "preview_inspect") {
      const slug = typeof call.args.slug === "string" ? call.args.slug : "home";
      if (call.args.action === "scroll" && typeof call.args.sectionId === "string") {
        stage.scroll(slug, call.args.sectionId);
        return { text: JSON.stringify({ scrolled: call.args.sectionId }), isError: false, focus: deriveAgentFocusTarget(call.name, call.args, "applied"), diff: null };
      }
      if (call.args.action === "run_flow") {
        const flow = await runFlow(slug, call.args.viewport as { w?: number; h?: number } | undefined, call.args.steps).catch((error: unknown) => ({ error: errorMessage(error) }));
        return { text: JSON.stringify(flow), isError: "error" in flow || !flow.passed, focus: deriveAgentFocusTarget(call.name, call.args, "applied"), diff: null };
      }
      const result = await stage.inspect(slug);
      return { text: JSON.stringify(result ?? { error: "The preview did not answer." }), isError: !result, focus: deriveAgentFocusTarget(call.name, call.args, "applied"), diff: null };
    }
    try {
      // The server returns {before, after} for update_section, so there is no pre-fetch of the page.
      const out = await api("POST /api/operator/tool", { body: { call: { name: call.name, args: call.args }, mode: live.current.mode, approved, branch, ...(turn.current ? { turnId: turn.current.id, userText: turn.current.userText.slice(0, 8000), tainted: turn.current.tainted } : {}) } });
      // A turn that has read untrusted text (viewer or outside-agent chunks) proposes instead of writing shared memory.
      if (turn.current && out.result && typeof out.result === "object" && (out.result as { tainted?: boolean }).tainted) turn.current.tainted = true;
      patch({ focus: out.focus });
      const key = touchedOf(call);
      if (key && out.risk !== "read") turn.current?.touched.add(key);
      markStep(call);
      const diff = out.result && typeof out.result === "object" ? (out.result as { diff?: { before: unknown; after: unknown } }).diff : undefined;
      return { text: JSON.stringify(out.result), isError: false, focus: out.focus, diff: diff?.before ? diff : null };
    } catch (error) {
      return { text: `Error: ${errorMessage(error)}`, isError: true, focus: reading, diff: null };
    }
  };

  /** Ticks the first open plan step that this call carries out. */
  const markStep = (call: OperatorToolCall) => {
    const plan = live.current.plan;
    if (!plan || plan.status !== "running") return;
    const index = plan.plan.steps.findIndex((step, i) => !plan.done.includes(i) && !plan.skipped.includes(i) && step.tool === call.name && (!step.action || step.action === call.args.action));
    if (index >= 0) patch({ plan: { ...plan, done: [...plan.done, index] } });
  };

  const loop = useCallback(async (signal: AbortSignal) => {
    const current = turn.current;
    const session = live.current.session;
    if (!current || !session) return;
    while (!signal.aborted) {
      if (current.steps >= OPERATOR_LOOP_LIMIT) { patch({ paused: true }); return; }
      current.steps += 1;
      const history = live.current.messages.filter((m) => !m.pending && !m.rewound && (m.role !== "assistant" || m.text || m.toolCalls?.length)).slice(-60)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 20_000), ...(m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}), ...(m.toolCallId ? { toolCallId: m.toolCallId } : {}), ...(m.toolName ? { toolName: m.toolName } : {}) }));
      const system = buildOperatorSystemPrompt({ brief: brief.current, mode: live.current.mode, locale, defaultLocale, branch, target, allowDirectMainCommit: repo.current?.allowDirectMainCommit ?? false, codeAccess: code.current, memoryIndex: memIndex.current, context: current.context });
      const assistantId = uid();
      setMessages((prev) => [...prev, { id: assistantId, role: "assistant", text: "", thinking: "", toolCalls: [], turnId: current.id, at: now(), pending: true, startedAt: Date.now() }]);
      const calls: OperatorToolCall[] = [];
      let failed: string | null = null;
      try {
        const response = await fetch("/api/operator/stream", { method: "POST", signal, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: session.id, ...(profileId ? { profileId } : {}), ...(profileId && model ? { model } : {}), system, messages: history, tools: true }) });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new Error(payload?.error?.message ?? `The Operator answered ${response.status}.`);
        }
        // Deltas are buffered and flushed at most once per animation frame (about 60 Hz), not one state clone per token.
        let pendingText = "";
        let pendingThinking = "";
        let frame = 0;
        const flush = () => {
          frame = 0;
          if (!pendingText && !pendingThinking) return;
          const text = pendingText;
          const thinking = pendingThinking;
          pendingText = "";
          pendingThinking = "";
          setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + text, thinking: (m.thinking ?? "") + thinking } : m)));
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(flush); };
        try {
          for await (const event of readSse(response, signal)) {
            if (event.type === "thinking_delta") { pendingThinking += event.text; schedule(); }
            else if (event.type === "text_delta") { pendingText += event.text; schedule(); }
            else if (event.type === "tool_call" && isOperatorTool(event.call.name)) { flush(); calls.push(event.call); setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, toolCalls: [...calls] } : m))); }
            else if (event.type === "usage") patch((prev) => ({ usage: { input: prev.usage.input + event.inputTokens, output: prev.usage.output + event.outputTokens } }));
            else if (event.type === "error") failed = event.message;
          }
        } finally {
          if (frame) cancelAnimationFrame(frame);
          flush();
        }
      } catch (error) {
        if (signal.aborted) break;
        failed = error instanceof Error ? error.message : String(error);
      }
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: false, endedAt: Date.now() } : m)));
      if (failed) { patch({ error: failed }); break; }
      if (calls.length === 0) break;
      const runCard = async (call: OperatorToolCall, cardId: string) => {
        const out = await runTool(call, signal);
        setMessages((prev) => prev.map((m) => (m.id === cardId ? { ...m, text: out.text, isError: out.isError, focus: out.focus, diff: out.diff, pending: false, endedAt: Date.now() } : m)));
      };
      const addCard = (call: OperatorToolCall) => {
        const cardId = uid();
        setMessages((prev) => [...prev, { id: cardId, role: "tool", text: "", toolCallId: call.id, toolName: call.name, turnId: current.id, at: now(), pending: true, startedAt: Date.now(), call, focus: deriveAgentFocusTarget(call.name, call.args, "reading") }]);
        return cardId;
      };
      // The leading run of read-only calls goes out in parallel; every mutating call after it runs strictly in order.
      const isParallelRead = (call: OperatorToolCall) => call.name !== "plan" && call.name !== "preview_inspect" && classifyOperatorCall(call, policy()).risk === "read";
      let lead = 0;
      while (lead < calls.length && isParallelRead(calls[lead]!)) lead++;
      if (lead > 1 && !signal.aborted) {
        const cards = calls.slice(0, lead).map((call) => ({ call, cardId: addCard(call) }));
        await Promise.all(cards.map(({ call, cardId }) => runCard(call, cardId)));
      }
      for (const call of calls.slice(lead > 1 ? lead : 0)) {
        if (signal.aborted) break;
        await runCard(call, addCard(call));
      }
      // A proposed plan ends the turn: nothing else runs until the user answers it.
      if (calls.some((call) => call.name === "plan")) break;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, defaultLocale, branch, target, profileId, model, patch, setMessages]);

  const finishTurn = useCallback(async () => {
    const current = turn.current;
    if (!current) return;
    const plan = live.current.plan;
    if (plan?.status === "running" && !live.current.paused) patch({ plan: { ...plan, status: "done" } });
    if (!live.current.paused) {
      await api("POST /api/operator/checkpoints/:turnId/commit", { params: { turnId: current.id }, body: { touched: [...current.touched] } }).catch(() => {});
      turn.current = null;
    }
    patch({ running: false });
    await persist();
  }, [patch, persist]);

  const send = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || live.current.running) return;
    patch({ running: true, error: null, paused: false });
    try {
      const session = await ensureSession(trimmed);
      const begun = await api("POST /api/operator/checkpoints/begin", { body: { sessionId: session.id } });
      // Auto-context: the best few chunks this user may read, fetched once per turn (keyword search costs no AI quota).
      const ctx = await api("POST /api/kb/context", { body: { query: trimmed.slice(0, 4000), ...(target ? { focus: target } : {}) } }).catch(() => null);
      turn.current = { id: begun.turnId, touched: new Set(), steps: 0, userText: trimmed, context: ctx ? renderContextBlock(ctx.hits) : "", tainted: ctx?.tainted ?? false };
      setMessages((prev) => [...prev, { id: uid(), role: "user", text: target ? `${trimmed}\n\nTarget: ${target}` : trimmed, turnId: begun.turnId, at: now() }]);
      abort.current = new AbortController();
      await loop(abort.current.signal);
    } catch (error) {
      patch({ error: errorMessage(error) });
    }
    await finishTurn();
  }, [ensureSession, loop, finishTurn, patch, setMessages, target]);

  const resume = useCallback(async () => {
    if (!turn.current || live.current.running) return;
    turn.current.steps = 0;
    patch({ running: true, paused: false });
    abort.current = new AbortController();
    await loop(abort.current.signal);
    await finishTurn();
  }, [loop, finishTurn, patch]);

  const stop = useCallback(() => {
    abort.current?.abort();
    approvalResolver.current?.("reject");
    approvalResolver.current = null;
    patch({ running: false, approval: null, paused: false });
    void finishTurn();
  }, [patch, finishTurn]);

  const rewind = useCallback(async (turnId: string) => {
    await api("POST /api/operator/checkpoints/:turnId/rewind", { params: { turnId } });
    setMessages((prev) => prev.map((m) => (m.turnId === turnId ? { ...m, rewound: true } : m)));
    await persist();
  }, [persist, setMessages]);

  const setMode = useCallback((mode: OperatorMode) => { localStorage.setItem(MODE_KEY, mode); patch({ mode }); }, [patch]);
  const cycleMode = useCallback(() => setMode(nextOperatorMode(live.current.mode)), [setMode]);

  /** Approve: switch to Auto (or keep Bypass) and run the plan as written, minus any step the user unticked. */
  const approvePlan = useCallback(async (skipped: number[], bypass = false) => {
    const plan = live.current.plan;
    if (!plan || live.current.running) return;
    setMode(bypass ? "bypass" : "auto");
    patch({ plan: { ...plan, status: "running", skipped, done: [] } });
    const keep = plan.plan.steps.map((step, i) => ({ n: i + 1, step })).filter(({ n }) => !skipped.includes(n - 1));
    const lines = keep.map(({ n, step }) => `${n}. ${step.title}${step.args ? ` ${JSON.stringify(step.args)}` : ""}`).join("\n");
    await send(`Approved. Run the plan exactly as written, in order, then verify.${skipped.length ? ` Skip step ${skipped.map((i) => i + 1).join(", ")}.` : ""}\n${lines}`);
  }, [patch, send, setMode]);
  const rejectPlan = useCallback(async (feedback: string) => {
    const plan = live.current.plan;
    if (!plan) return;
    patch({ plan: { ...plan, status: "rejected" } });
    if (feedback.trim()) await send(`Revise the plan: ${feedback.trim()}`);
  }, [patch, send]);

  return { state, send, resume, stop, rewind, setMode, cycleMode, answerApproval, openSession, approvePlan, rejectPlan };
}
