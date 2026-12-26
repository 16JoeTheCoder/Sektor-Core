import {
  type AgentFocusTarget, type InspectResultMessage, type LlmProfileInfo, type OperatorLaunchContext, type OperatorSessionSummary, type OperatorVisibility, type SlashPlaybook, type TargetPickedMessage,
} from "@sektor/core";
import { ClipboardList, Download, Eye, GitBranch, GitMerge, MonitorPlay, PanelLeft, Plus, RotateCcw, ScanSearch, Send, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, uploadMedia } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { Button, cx } from "../ui/kit";
import { AssistantBlock, CodeBackdrop, PlanCard, ToolCard } from "./AgentParts";
import { useOperator, type StageBridge } from "./engine";
import { LiveFollowStage, type StageHandle } from "./LiveFollowStage";
import { MODE_LABEL, OperatorComposer, modelKey, type ComposerHandle } from "./OperatorComposer";

const MODEL_KEY = "sektor.agent.model";
type Diagnostic = { slug: string; result: InspectResultMessage } | { slug: string; error: string };
const VIS_KEY = "sektor.agent.visibility";
const STAGE_KEY = "sektor.agent.stage";
const STARTERS = [
  { label: "Plan a sharper hero headline", prompt: "Change the home hero headline to \"Your whole site, one Worker.\" and check SEO after.", mode: "plan" as const },
  { label: "Audit and fix SEO", prompt: "Run an SEO audit on every page and fix what you can on the drafts.", mode: "auto" as const },
  { label: "Write a blog post", prompt: "Write a 600-word blog post announcing our new Agent, with a title, excerpt, tags and SEO, as a draft.", mode: "auto" as const },
  { label: "Find low stock", prompt: "Which SKUs are low on stock? Propose restock quantities.", mode: "plan" as const },
];

export function OperatorWorkspace({ launch, onClose }: { launch?: OperatorLaunchContext | null; onClose?: () => void }) {
  const { i18n, installedSectors } = useAdmin();
  const [sessions, setSessions] = useState<OperatorSessionSummary[]>([]);
  const [profiles, setProfiles] = useState<LlmProfileInfo[]>([]);
  const [playbooks, setPlaybooks] = useState<SlashPlaybook[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>(() => localStorage.getItem(MODEL_KEY) ?? "");
  const [pageSlugs, setPageSlugs] = useState<string[]>(["home"]);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [locale, setLocale] = useState(i18n.defaultLocale);
  const [branch, setBranch] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(launch?.targetRef ?? null);
  const [follow, setFollow] = useState(true);
  const [targeting, setTargeting] = useState(false);
  const [manualFocus, setManualFocus] = useState<AgentFocusTarget | null>(launch?.focusTarget ?? null);
  const [refresh, setRefresh] = useState(0);
  const [pane, setPane] = useState<"chat" | "stage">("chat");
  const [visibility, setVisibilityState] = useState<OperatorVisibility>(() => (localStorage.getItem(VIS_KEY) as OperatorVisibility | null) ?? "medium");
  const [stageOpen, setStageOpen] = useState(() => localStorage.getItem(STAGE_KEY) === "1");
  const [railOpen, setRailOpen] = useState(true);
  const setVisibility = (value: OperatorVisibility) => { localStorage.setItem(VIS_KEY, value); setVisibilityState(value); };
  const toggleStage = (open: boolean) => { localStorage.setItem(STAGE_KEY, open ? "1" : "0"); setStageOpen(open); };
  const stageHandle = useRef<StageHandle | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const bridge = useMemo<StageBridge>(() => ({
    scroll: (slug, sectionId) => stageHandle.current?.scroll(slug, sectionId),
    inspect: (slug) => stageHandle.current?.inspect(slug) ?? Promise.resolve(null),
  }), []);
  // The selected "profile::model" falls back to the default profile's default model.
  const [profileId, model] = useMemo(() => {
    const [pid, m] = selectedModel.split("::");
    const profile = profiles.find((p) => p.id === pid && p.enabledModels.includes(m ?? "")) ? profiles.find((p) => p.id === pid) : profiles.find((p) => p.isDefault) ?? profiles[0];
    if (!profile) return [null, null] as const;
    return [profile.id, profile.id === pid && m ? m : profile.defaultModel] as const;
  }, [selectedModel, profiles]);
  const selectModel = useCallback((key: string) => { localStorage.setItem(MODEL_KEY, key); setSelectedModel(key); }, []);
  const op = useOperator({ stage: bridge, profileId, model, locale, defaultLocale: i18n.defaultLocale, branch, target });
  const { state } = op;
  const focus = state.focus ?? manualFocus;

  const loadSessions = useCallback(() => { api("GET /api/operator/sessions").then(setSessions, () => {}); }, []);
  useEffect(() => {
    loadSessions();
    api("GET /api/operator/profiles").then(setProfiles, () => {});
    api("GET /api/operator/playbooks").then(setPlaybooks, () => {});
    api("GET /api/pages").then((list) => setPageSlugs(list.map((p) => p.slug)), () => {});
  }, [loadSessions]);
  // Reload the session list only when a turn finishes (true -> false), not on mount (that was a duplicate request).
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !state.running) { loadSessions(); setRefresh((r) => r + 1); }
    wasRunning.current = state.running;
  }, [state.running, loadSessions]);
  useEffect(() => { if (state.focus?.status === "applied" || state.focus?.status === "editing") setRefresh((r) => r + 1); }, [state.focus]);
  const lastText = state.messages.at(-1)?.text.length ?? 0;
  // Only follow the bottom once there is a conversation; an empty chat keeps its welcome text in view on phones.
  useEffect(() => { if (state.messages.length || diagnostic || inspecting) bottom.current?.scrollIntoView({ block: "end" }); }, [state.messages.length, lastText, state.approval, state.plan?.status, diagnostic, inspecting]);
  useEffect(() => { if (launch) { setTarget(launch.targetRef); setManualFocus(launch.focusTarget); composer.current?.set(launch.suggestedPrompt ?? ""); composer.current?.focus(); } }, [launch]);

  const mentionables = useMemo(() => [
    ...pageSlugs.map((slug) => `@page:${slug}`),
    ...installedSectors.filter((s) => !s.archived).map((s) => `@sector:${s.slug}`),
    "@repo:apps/sektor/sektor.schema.json",
  ], [pageSlugs, installedSectors]);

  // Stable callbacks: the memoised composer re-renders only when its own inputs change.
  const sendRef = useRef(op.send);
  sendRef.current = op.send;
  const playbooksRef = useRef(playbooks);
  playbooksRef.current = playbooks;
  const submit = useCallback((value: string) => {
    const playbook = /^\/([a-z0-9-]+)$/.exec(value)?.[1];
    const pb = playbook ? playbooksRef.current.find((p) => p.command === playbook) : undefined;
    if (pb) op.setMode(pb.mode);
    void sendRef.current(pb ? pb.prompt : value);
  }, [op.setMode]);
  const attach = useCallback(async (file: File) => {
    try {
      const { asset } = await uploadMedia(file, () => {});
      toast(`${asset.filename} attached.`, "ok");
      return `@media:${asset.id}`;
    } catch (error) { toast(errorMessage(error), "warn"); return null; }
  }, []);

  const toggleWorktree = async () => {
    if (branch) return;
    try {
      const slug = `op-${(state.session?.id ?? crypto.randomUUID()).replace(/[^a-z0-9]/gi, "").slice(-8).toLowerCase()}`;
      // Every page can join the branch later (the server adds it on first edit); start with the site's pages.
      await api("POST /api/agents/branches", { body: { slug, label: "Operator worktree", pages: pageSlugs.slice(0, 20) } });
      setBranch(slug);
      toast("Edits now go to a worktree branch. Merge & Publish when you are happy.", "ok");
    } catch (error) { toast(errorMessage(error), "warn"); }
  };
  const mergeWorktree = async (publish: boolean) => {
    if (!branch) return;
    try {
      if (publish) await api("POST /api/agents/branches/:slug/merge", { params: { slug: branch }, body: { strategy: "ours" } });
      else await api("DELETE /api/agents/branches/:slug", { params: { slug: branch } });
      toast(publish ? "Worktree merged into the drafts." : "Worktree discarded.", "ok");
      setBranch(null);
      setRefresh((r) => r + 1);
    } catch (error) { toast(errorMessage(error), "warn"); }
  };

  const onPicked = (picked: TargetPickedMessage) => {
    setTargeting(false);
    const ref = `@page:${picked.slug}${picked.sectionId ? `#${picked.sectionId}` : ""}${picked.fieldPath ? picked.fieldPath : ""}`;
    setTarget(ref);
    composer.current?.insert(`${ref} `);
    composer.current?.focus();
  };
  const targetRef = useRef(target);
  targetRef.current = target;
  /** Opens the Live stage on its preview, waits for the iframe handshake (5 s), then shows the diagnostic card. */
  const inspectNow = useCallback(async () => {
    const slug = targetRef.current?.startsWith("@page:") ? targetRef.current.slice(6).split("#")[0] || "home" : "home";
    toggleStage(true);
    const narrow = !window.matchMedia("(min-width: 64rem)").matches;
    if (narrow) setPane("stage");
    setInspecting(true);
    setDiagnostic(null);
    // Let the stage paint (it was display:none) so the iframe has a real viewport before measuring.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const result = stageHandle.current ? await stageHandle.current.inspect(slug) : null;
    setInspecting(false);
    if (narrow) setPane("chat");
    setDiagnostic(result ? { slug, result } : { slug, error: "The live preview did not answer within 5 seconds. Open the stage's Live Preview tab, wait for the page to load, then try again." });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const sendDiagnostic = () => {
    if (!diagnostic || !("result" in diagnostic)) return;
    const r = diagnostic.result;
    const text = `Viewport check on /${diagnostic.slug === "home" ? "" : diagnostic.slug}: ${r.viewport.width}×${r.viewport.height}, visible sections ${r.visibleSections.join(", ") || "none"}, horizontal overflow ${r.overflowX}px, broken images ${r.brokenImages}. Fix any layout problem this shows.`;
    setDiagnostic(null);
    if (state.running) composer.current?.insert(text, "\n");
    else void op.send(text);
  };
  const toggleTargeting = useCallback(() => { setTargeting((t) => !t); toggleStage(true); setPane("stage"); }, []);
  const clearTarget = useCallback(() => setTarget(null), []);

  const exportChat = () => {
    const lines = state.messages.filter((m) => !m.pending).map((m) => m.role === "user" ? `## You\n\n${m.text}` : m.role === "tool" ? `\`${m.toolName}.${String(m.call?.args.action ?? "")}\` ${m.isError ? "failed" : "ok"}: ${m.text.slice(0, 400)}` : `## Agent\n\n${m.text}`);
    const blob = new Blob([`# ${state.session?.title ?? "Agent chat"}\n\n${lines.join("\n\n")}\n`], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `agent-${(state.session?.id ?? "chat").slice(-8)}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const planCallId = state.plan?.callId;
  const busyTool = [...state.messages].reverse().find((m) => m.role === "tool" && m.pending);
  const busyLabel = busyTool ? `${busyTool.toolName}.${String(busyTool.call?.args.action ?? "")} · ${busyTool.focus?.label ?? ""}` : null;
  const usage = visibility !== "low" && state.usage.input + state.usage.output > 0 ? `${state.usage.input.toLocaleString()} in · ${state.usage.output.toLocaleString()} out` : "";
  return (
    <div className={cx("agent-shell grid h-full min-h-0 grid-cols-1", railOpen && "xl:grid-cols-[15rem_minmax(0,1fr)]", stageOpen && (railOpen ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] xl:grid-cols-[15rem_minmax(0,1fr)_minmax(0,0.85fr)]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]"))} data-testid="operator-workspace" data-visibility={visibility}>
      {/* Left rail: sessions, worktree */}
      {railOpen && (
        <aside className="hidden min-h-0 flex-col border-r border-line bg-side xl:flex" aria-label="Agent sessions">
          <div className="flex items-center gap-2 p-3">
            <Button size="sm" variant="primary" icon={Plus} className="flex-1" onClick={() => void op.openSession(null)} testId="new-session">New chat</Button>
          </div>
          <p className="px-4 pb-1 text-2xs font-semibold tracking-wide text-dim uppercase">Recent</p>
          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" data-testid="session-list">
            {sessions.length === 0 && <li className="px-2 py-3 text-xs text-dim">No chats yet.</li>}
            {sessions.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => void op.openSession(s.id)} className={cx("w-full rounded-lg px-2.5 py-2 text-left", state.session?.id === s.id ? "adm-nav-active" : "hover:bg-raised")}>
                  <span className="block truncate text-xs font-medium text-ink">{s.title}</span>
                  <span className="num text-2xs text-dim">{MODE_LABEL[s.mode]} · {s.messageCount} msgs</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="grid gap-2 border-t border-line p-3" data-testid="worktree">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-ink"><GitBranch size={13} aria-hidden />Worktree branch</p>
            {branch ? (
              <>
                <p className="num truncate text-2xs text-dim">{branch}</p>
                <div className="flex gap-1.5"><Button size="sm" variant="primary" icon={GitMerge} onClick={() => void mergeWorktree(true)} testId="worktree-merge">Merge &amp; Publish</Button><Button size="sm" icon={Trash2} onClick={() => void mergeWorktree(false)} testId="worktree-discard">Discard</Button></div>
              </>
            ) : (
              <label className="flex items-center justify-between gap-2 text-xs text-soft">Edit pages on a branch
                <input type="checkbox" role="switch" className="switch" checked={false} onChange={() => void toggleWorktree()} data-testid="worktree-toggle" />
              </label>
            )}
          </div>
        </aside>
      )}

      {/* Center: the chat */}
      <section className={cx("relative min-h-0 flex-col overflow-hidden lg:flex", pane === "chat" ? "flex" : "hidden")} aria-label="Conversation">
        <CodeBackdrop />
        <header className="relative z-10 flex items-center gap-2 border-b border-line bg-[color-mix(in_oklab,var(--adm-bg)_82%,transparent)] px-3 py-2 backdrop-blur">
          <button type="button" className="icon-btn hidden xl:grid" aria-label={railOpen ? "Hide chats" : "Show chats"} aria-pressed={railOpen} onClick={() => setRailOpen(!railOpen)}><PanelLeft size={16} aria-hidden /></button>
          <span className="text-accent" aria-hidden>✦</span>
          <p className="min-w-0 truncate font-display text-sm font-semibold" data-testid="agent-title">{state.session?.title ?? "Sektor Agent"}</p>
          <div className="ml-auto flex items-center gap-1.5">
            <span className="hidden items-center gap-1 text-2xs text-dim sm:inline-flex"><Eye size={13} aria-hidden />Detail</span>
            <div role="radiogroup" aria-label="How much thinking and streaming to show" className="inline-flex rounded-lg border border-line bg-well p-0.5" data-testid="visibility">
              {(["low", "medium", "high"] as const).map((v) => (
                <button key={v} type="button" role="radio" aria-checked={visibility === v} data-testid={`visibility-${v}`} onClick={() => setVisibility(v)}
                  className={cx("rounded-md px-2 py-0.5 text-2xs font-semibold capitalize", visibility === v ? "bg-accent text-accent-ink" : "text-dim hover:text-ink")}>{v === "medium" ? "Med" : v}</button>
              ))}
            </div>
            <button type="button" className={cx("chip hidden h-7 min-h-0 max-w-56 gap-1.5 px-2.5 text-2xs lg:inline-flex", stageOpen && "border-accent text-ink")} aria-pressed={stageOpen} onClick={() => toggleStage(!stageOpen)} data-testid="stage-toggle">
              <MonitorPlay size={13} aria-hidden /><span className="truncate">{focus ? focus.label : "Live stage"}</span>
            </button>
            {state.messages.length > 0 && <button type="button" className="icon-btn size-7! hidden sm:grid" aria-label="Export chat as Markdown" title="Export chat as Markdown" data-testid="export-chat" onClick={exportChat}><Download size={14} aria-hidden /></button>}
            <button type="button" className="chip h-7 min-h-0 px-2.5 text-2xs lg:hidden" onClick={() => setPane("stage")}>Stage</button>
            {onClose && <button type="button" className="icon-btn" aria-label="Close Agent" onClick={onClose}><X size={16} aria-hidden /></button>}
          </div>
        </header>

        <div className="relative z-10 min-h-0 flex-1 overflow-y-auto" data-testid="operator-stream">
          <div className="mx-auto grid w-full max-w-[46rem] gap-5 px-4 pt-6 pb-8">
            {state.messages.length === 0 && (
              <div className="grid gap-6 pt-[8vh]" data-testid="agent-empty">
                <div className="grid gap-2">
                  <p className="font-display text-[clamp(1.6rem,3.2vw,2.3rem)] leading-tight font-semibold tracking-tight">What should we change on the site?</p>
                  <p className="max-w-[34rem] text-sm text-soft">Pages, products, stock, posts, SEO, redirects, languages, theme and code. Point at anything with @, pick a playbook with /, and Shift+Tab to switch mode.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {STARTERS.map((starter) => (
                    <button key={starter.label} type="button" className="agent-starter" data-testid="agent-starter" onClick={() => { composer.current?.set(starter.prompt); op.setMode(starter.mode); composer.current?.focus(); }}>
                      <span className="text-sm font-medium text-ink">{starter.label}</span>
                      <span className="num text-2xs text-dim">{MODE_LABEL[starter.mode]} mode</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {state.messages.map((m, i) => {
              if (m.role === "user") {
                const turnStart = m.turnId && state.messages.findIndex((x) => x.turnId === m.turnId) === i;
                return (
                  <div key={m.id} className={cx("ml-auto grid min-w-0 max-w-[85%] gap-1", m.rewound && "opacity-50")}>
                    {/^Approved\. Run the plan/.test(m.text)
                      ? <p className={cx("agent-user flex items-center gap-2 text-xs", m.rewound && "line-through")} data-testid="plan-approved-chip"><ClipboardList size={14} className="text-accent" aria-hidden />Approved the plan{/Skip step ([\d, ]+)/.exec(m.text) ? `, skipping step ${/Skip step ([\d, ]+)/.exec(m.text)![1]}` : ""}</p>
                      : <p className={cx("agent-user [overflow-wrap:anywhere]", m.rewound && "line-through")}>{m.text}</p>}
                    {turnStart && !m.rewound && !state.running && m.turnId && (
                      <button type="button" className="justify-self-end text-2xs text-dim hover:text-ink" data-testid="rewind-turn" onClick={() => void op.rewind(m.turnId!).then(() => { setRefresh((r) => r + 1); toast("Turn rewound. Every change it made is undone.", "ok"); }).catch((e: unknown) => toast(errorMessage(e), "warn"))}>
                        <RotateCcw size={11} className="mr-1 inline" aria-hidden />Rewind turn
                      </button>
                    )}
                    {m.rewound && <span className="justify-self-end text-2xs text-dim">Rewound</span>}
                  </div>
                );
              }
              if (m.role === "tool") {
                if (m.toolName === "plan" && state.plan && m.toolCallId === planCallId) {
                  return <PlanCard key={m.id} state={state.plan} running={state.running} onApprove={(skipped, bypass) => void op.approvePlan(skipped, bypass)} onReject={(feedback) => void op.rejectPlan(feedback)} />;
                }
                if (m.toolName === "plan") return null;
                return <ToolCard key={m.id} message={m} visibility={visibility} onJump={(f) => { setManualFocus(f); setFollow(true); toggleStage(true); setPane("stage"); }} />;
              }
              return <AssistantBlock key={m.id} message={m} visibility={visibility} />;
            })}
            {state.approval && (
              <div className="agent-plan grid gap-3 p-4" role="alertdialog" aria-label="Approve this action" data-testid="permission-card">
                <p className="text-sm font-semibold">Allow <span className="num">{state.approval.call.name}.{String(state.approval.call.args.action ?? "")}</span>?</p>
                <p className="text-xs text-soft">{state.approval.focus.label} · {state.approval.reason}</p>
                <pre className="num well max-h-40 overflow-auto p-2 text-2xs text-soft">{JSON.stringify(state.approval.call.args, null, 2)}</pre>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => op.answerApproval("approve")} testId="approve">Allow once</Button>
                  <Button onClick={() => op.answerApproval("approve_auto")} testId="approve-auto">Allow &amp; switch to Auto</Button>
                  <Button variant="ghost" onClick={() => op.answerApproval("reject")} testId="reject">Reject</Button>
                </div>
              </div>
            )}
            {state.paused && (
              <div className="agent-plan flex items-center gap-3 p-3" data-testid="continue-card"><p className="flex-1 text-xs text-soft">Paused after 12 steps so you can check the work.</p><Button size="sm" variant="primary" onClick={() => void op.resume()}>Continue</Button></div>
            )}
            {(inspecting || diagnostic) && (
              <div className="agent-diag grid gap-2 p-3" role="status" data-testid="viewport-diagnostic">
                <p className="flex items-center gap-2 text-xs font-semibold"><ScanSearch size={14} className="text-accent" aria-hidden />Viewport diagnostic{diagnostic ? ` · /${diagnostic.slug === "home" ? "" : diagnostic.slug}` : ""}</p>
                {inspecting && <p className="text-xs text-soft agent-shimmer">Opening the live preview and measuring…</p>}
                {diagnostic && "result" in diagnostic && (
                  <>
                    <dl className="num grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                      <div><dt className="text-dim">Viewport</dt><dd>{diagnostic.result.viewport.width}×{diagnostic.result.viewport.height}</dd></div>
                      <div><dt className="text-dim">Overflow</dt><dd className={diagnostic.result.overflowX > 0 ? "text-warn" : ""}>{diagnostic.result.overflowX}px</dd></div>
                      <div><dt className="text-dim">Broken images</dt><dd className={diagnostic.result.brokenImages > 0 ? "text-warn" : ""}>{diagnostic.result.brokenImages}</dd></div>
                      <div><dt className="text-dim">Visible</dt><dd className="truncate" title={diagnostic.result.visibleSections.join(", ")}>{diagnostic.result.visibleSections.length} sections</dd></div>
                    </dl>
                    <div className="flex gap-2"><Button size="sm" variant="primary" icon={Send} onClick={sendDiagnostic} testId="diagnostic-send">Send to Agent</Button><Button size="sm" variant="ghost" onClick={() => setDiagnostic(null)}>Dismiss</Button></div>
                  </>
                )}
                {diagnostic && "error" in diagnostic && <div className="flex items-start gap-2"><p className="flex-1 text-xs text-warn" data-testid="diagnostic-error">{diagnostic.error}</p><Button size="sm" variant="ghost" onClick={() => setDiagnostic(null)}>Dismiss</Button></div>}
              </div>
            )}
            {state.error && <p role="alert" className="rounded-[var(--adm-r)] bg-[var(--adm-danger-soft)] px-3 py-2 text-xs text-bad">{state.error}</p>}
            <div ref={bottom} />
          </div>
        </div>

        <OperatorComposer ref={composer} initialText={launch?.suggestedPrompt ?? ""} mode={state.mode} running={state.running} profiles={profiles}
          selectedModel={profileId && model ? modelKey(profileId, model) : ""} onSelectModel={selectModel} locales={i18n.locales} locale={locale} onLocale={setLocale}
          target={target} onClearTarget={clearTarget} onPickTarget={setTarget} busyLabel={busyLabel} usage={usage} mentionables={mentionables} playbooks={playbooks}
          targeting={targeting} onTargeting={toggleTargeting} onInspect={inspectNow} onAttach={attach} onSubmit={submit} onSetMode={op.setMode} onCycleMode={op.cycleMode} onStop={op.stop} />
      </section>

      {/* Right stage */}
      <div className={cx("min-h-0 min-w-0 flex-col border-l border-line", pane === "stage" ? "flex" : "hidden", stageOpen ? "lg:flex" : "lg:hidden")}>
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <button type="button" className="chip lg:hidden" onClick={() => setPane("chat")}>Back to chat</button>
          <button type="button" className="icon-btn ml-auto hidden lg:grid" aria-label="Hide stage" onClick={() => toggleStage(false)}><X size={15} aria-hidden /></button>
        </div>
        <LiveFollowStage focus={focus} refresh={refresh} follow={follow} setFollow={setFollow} targeting={targeting} onTargetPicked={onPicked} bind={(h) => { stageHandle.current = h; }} />
      </div>
    </div>
  );
}
