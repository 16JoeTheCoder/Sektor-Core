import { estimateTokens, MCP_TOOLS, mcpInputs, type McpToolName } from "@sektor/core";
import { Play } from "lucide-react";
import { useId, useState } from "react";
import { isRecord, str } from "../../../components/props";
import { useAdmin } from "../../lib/context";
import { api } from "../../lib/api";
import { formatNumber } from "../../lib/format";
import { Badge, Button, CopyButton, cx, JsonView, Panel, Segmented } from "../../ui/kit";

interface Preset { label: string; args: Record<string, unknown>; /** Filled with the live _rev of this page before it runs. */ revOf?: string }
const TOOLS: Record<McpToolName, { detail: string; presets: Preset[] }> = {
  site_brief: { detail: "The whole site in a few hundred tokens", presets: [{ label: "Read the brief", args: {} }, { label: "Rebuild it", args: { refresh: true } }] },
  cms_read: { detail: "Read one thing at a time", presets: [{ label: "List pages", args: { target: "pages" } }, { label: "Home draft", args: { target: "page", slug: "home", draft: true } }, { label: "Hero schema", args: { target: "schema", id: "hero" } }, { label: "Facts", args: { target: "facts" } }, { label: "Theme", args: { target: "theme" } }] },
  cms_patch: { detail: "Change content with a small patch", presets: [{ label: "Dry run a headline", revOf: "home", args: { mode: "page", slug: "home", _rev: 1, dryRun: true, label: "Try a new headline", ops: [{ op: "replace", path: "/sections/0/props/headline", value: "Your whole site in one Worker, ready today" }] } }, { label: "Dry run SEO", revOf: "home", args: { mode: "page", slug: "home", _rev: 1, dryRun: true, ops: [{ op: "replace", path: "/seo/description", value: "Pages, media, blog and agent tools in one Cloudflare Worker that you own and deploy yourself." }] } }] },
  cms_verify: { detail: "Score the site before it ships", presets: [{ label: "Whole site", args: { scope: "site" } }, { label: "Home page", args: { scope: "page", slug: "home" } }, { label: "Theme contrast", args: { scope: "theme" } }] },
  cms_memory: { detail: "Decisions, branches and rollbacks", presets: [{ label: "Recent sessions", args: { action: "flight_sessions", limit: 10 } }, { label: "Search decisions", args: { action: "query", query: "" } }, { label: "Open branches", args: { action: "branch_list" } }, { label: "Open faults", args: { action: "sentinel_list" } }] },
};
interface Result { tool: McpToolName; ms: number; tokens: number; ok: boolean; value: unknown }
let rpcId = 0;

async function callTool(name: McpToolName, args: Record<string, unknown>): Promise<Result> {
  const started = performance.now();
  const tool = name;
  const response = await fetch("/mcp", {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  const ms = performance.now() - started;
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { return { tool, ms, tokens: estimateTokens(text), ok: false, value: text || `HTTP ${response.status}` }; }
  if (!isRecord(payload) || !isRecord(payload.result)) return { tool, ms, tokens: estimateTokens(text), ok: false, value: isRecord(payload) ? (payload.error ?? payload) : payload };
  const { result } = payload;
  const content = Array.isArray(result.content) ? (result.content as unknown[]) : [];
  const value = result.structuredContent ?? (isRecord(content[0]) ? str(content[0].text) : result);
  return { tool, ms, tokens: estimateTokens(typeof value === "string" ? value : JSON.stringify(value)), ok: result.isError !== true, value };
}

export default function Playground({ onRun }: { onRun: () => void }) {
  const { canEdit } = useAdmin();
  const id = useId();
  const [tool, setTool] = useState<McpToolName>("site_brief");
  const [preset, setPreset] = useState("Read the brief");
  const [text, setText] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [view, setView] = useState<"request" | "output">("request");
  const [raw, setRaw] = useState(false);
  const presets = TOOLS[tool].presets;
  const brief = result?.tool === "site_brief" && isRecord(result.value) && typeof result.value.brief === "string" ? result.value.brief : null;

  const choose = async (name: McpToolName, option: Preset) => {
    setTool(name);
    setPreset(option.label);
    let args = option.args;
    setText(JSON.stringify(args, null, 2));
    if (option.revOf) {
      const page = await api("GET /api/pages/:slug", { params: { slug: option.revOf } }).catch(() => null);
      if (page) { args = { ...args, _rev: page._rev }; setText(JSON.stringify(args, null, 2)); }
    }
  };
  let issue: string | null = null;
  let parsed: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(text);
    const check = mcpInputs[tool].safeParse(value);
    if (!check.success) { const first = check.error.issues[0]; issue = first ? `${first.path.join(".") || "Arguments"}: ${first.message}` : "These arguments are not valid."; }
    if (isRecord(value)) parsed = value;
  } catch { issue = "This is not valid JSON."; }

  const run = async () => {
    if (!parsed) return;
    setBusy(true);
    setView("output");
    try { setResult(await callTool(tool, parsed)); onRun(); } catch { setResult({ tool, ms: 0, tokens: 0, ok: false, value: "Can't reach the server. Check your connection and try again." }); } finally { setBusy(false); }
  };

  return (
    <Panel title="Playground" action={<Button testId="mcp-run" variant="primary" icon={Play} busy={busy} disabled={!canEdit || !parsed} onClick={() => void run()}>Run tool</Button>}>
      <div role="radiogroup" aria-label="Tool" className="mb-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {MCP_TOOLS.map((name) => {
          const first = TOOLS[name].presets[0];
          return <button key={name} type="button" role="radio" aria-checked={tool === name} data-testid={`mcp-tool-${name}`} onClick={() => { if (first) void choose(name, first); setView("request"); }} className={cx("flex flex-col justify-start rounded-lg border px-3.5 py-2.5 text-left transition-colors", tool === name ? "border-blue bg-[#10203f]" : "border-line bg-well hover:border-edge")}><span className="num block text-[0.8125rem] font-semibold">{name}</span><span className="text-xs text-soft">{TOOLS[name].detail}</span></button>;
        })}
      </div>
      <div className="mb-3 lg:hidden"><Segmented label="Playground view" value={view} onChange={setView} options={[{ value: "request", label: "Arguments" }, { value: "output", label: "Output" }]} /></div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className={cx("min-w-0 content-start gap-3 lg:grid", view === "request" ? "grid" : "hidden")}>
          <div role="group" aria-label="Presets" className="flex flex-wrap gap-1.5">{presets.map((option) => <button key={option.label} type="button" className="chip" aria-pressed={preset === option.label} onClick={() => void choose(tool, option)}>{option.label}</button>)}</div>
          <textarea id={id} aria-label="Arguments as JSON" data-testid="mcp-args" spellCheck={false} className="input num min-h-20! max-h-72 !text-xs !leading-5 lg:h-72" aria-invalid={issue !== null} value={text} onChange={(event) => { setText(event.target.value); setPreset(""); }} />
          {issue && <p role="alert" className="text-xs text-[#fbc565]">{issue}</p>}
        </div>
        <div className={cx("min-w-0 content-start gap-3 lg:grid", view === "output" ? "grid" : "hidden")} aria-live="polite">
          <div className="flex min-h-7 flex-wrap items-center gap-2">
            {result ? <><Badge tone={result.ok ? "ok" : "warn"}>{result.ok ? "Succeeded" : "Returned an error"}</Badge><span className="num text-xs text-soft">{Math.round(result.ms)} ms</span><span className="num text-xs text-soft">about {formatNumber(result.tokens)} tokens</span><span className="ml-auto flex items-center gap-2">{brief !== null && <Segmented label="Output format" value={raw ? "json" : "text"} onChange={(next) => setRaw(next === "json")} options={[{ value: "text", label: "Text" }, { value: "json", label: "JSON" }]} />}<CopyButton text={typeof result.value === "string" ? result.value : JSON.stringify(result.value, null, 2)} /></span></> : <span className="label">Output</span>}
          </div>
          {result ? <div className={cx("transition-opacity", busy && "opacity-50")}>{brief !== null && !raw ? <div data-testid="mcp-output" tabIndex={0} className="well h-80 overflow-auto p-4 text-[0.8125rem] leading-6 whitespace-pre-wrap text-soft [overflow-wrap:anywhere]">{brief}</div> : <JsonView testId="mcp-output" value={result.value} className="h-80" />}</div> : <div data-testid="mcp-output" className="well grid h-80 place-items-center p-6 text-center text-soft">{busy ? "Running" : "Run the tool to see its reply here."}</div>}
        </div>
      </div>
    </Panel>
  );
}
