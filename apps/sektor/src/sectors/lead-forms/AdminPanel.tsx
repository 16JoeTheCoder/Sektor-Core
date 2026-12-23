import type { ModuleRecord } from "@sektor/core";
import {
  Archive,
  CheckCircle2,
  Code2,
  Inbox,
  Mail,
  MailOpen,
  Phone,
  Send,
  ShieldCheck,
  Sparkles,
  Webhook,
} from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../../admin/lib/api";
import { AdminContext } from "../../admin/lib/context";
import { plural, timeAgo } from "../../admin/lib/format";
import { Badge, Button, CopyButton, cx, Empty, ErrorState, Field, Panel, SearchInput, Skeleton } from "../../admin/ui/kit";
import type { CodeSectorAdminPanelProps } from "../admin-registry";

type LeadStatus = "new" | "replied" | "archived";

interface LeadData {
  name: string;
  email: string;
  company: string;
  phone: string;
  subject: string;
  message: string;
  sourcePath: string;
  leadStatus: LeadStatus;
}

function parseLead(record: ModuleRecord): LeadData {
  const d = record.data ?? {};
  const statusRaw = String(d.leadStatus ?? "new");
  const leadStatus: LeadStatus = statusRaw === "replied" || statusRaw === "archived" ? statusRaw : "new";
  return {
    name: String(d.name ?? "Unknown sender"),
    email: String(d.email ?? ""),
    company: String(d.company ?? ""),
    phone: String(d.phone ?? ""),
    subject: String(d.subject ?? "(No subject)"),
    message: String(d.message ?? ""),
    sourcePath: String(d.sourcePath ?? "/"),
    leadStatus,
  };
}

const STATUS_META: Record<LeadStatus, { label: string; tone: "info" | "ok" | "plain"; icon: typeof Mail }> = {
  new: { label: "New", tone: "info", icon: Mail },
  replied: { label: "Replied", tone: "ok", icon: CheckCircle2 },
  archived: { label: "Archived", tone: "plain", icon: Archive },
};

export function LeadFormsAdminPanel({ slug = "lead-forms", readOnly = false, onToast }: CodeSectorAdminPanelProps) {
  const admin = useContext(AdminContext);
  const [records, setRecords] = useState<ModuleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | LeadStatus>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyStatus, setBusyStatus] = useState<LeadStatus | null>(null);
  const [sendingTest, setSendingTest] = useState(false);

  // Settings state
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [webhookUrl, setWebhookUrl] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);

  const notify = useCallback(
    (msg: string, tone: "ok" | "err" = "ok") => {
      onToast?.(msg, tone);
    },
    [onToast],
  );

  const loadInbox = useCallback(async () => {
    setError(null);
    try {
      const [recRes, regRes] = await Promise.all([
        api("GET /api/modules/:slug/records", { params: { slug }, query: { limit: 100, offset: 0 } }),
        api("GET /api/sectors/registry/:slug", { params: { slug } }).catch(() => null),
      ]);
      setRecords(recRes.records);
      if (recRes.records.length > 0) {
        setSelectedId((prev) => (prev && recRes.records.some((r) => r.id === prev) ? prev : recRes.records[0]?.id ?? null));
      } else {
        setSelectedId(null);
      }
      if (regRes?.installedState?.config) {
        const cfg = regRes.installedState.config;
        setConfig(cfg);
        setWebhookUrl(typeof cfg.webhookUrl === "string" ? cfg.webhookUrl : "");
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const parsed = useMemo(() => records.map((record) => ({ record, lead: parseLead(record) })), [records]);

  const counts = useMemo(() => {
    const out = { all: parsed.length, new: 0, replied: 0, archived: 0 };
    for (const item of parsed) out[item.lead.leadStatus] += 1;
    return out;
  }, [parsed]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return parsed.filter(({ lead }) => {
      if (filter !== "all" && lead.leadStatus !== filter) return false;
      if (!q) return true;
      return `${lead.name} ${lead.email} ${lead.company} ${lead.subject} ${lead.message}`.toLowerCase().includes(q);
    });
  }, [parsed, filter, query]);

  const activeItem = filtered.find((item) => item.record.id === selectedId) ?? filtered[0] ?? null;

  const updateStatus = async (recordId: string, status: LeadStatus) => {
    if (readOnly) return;
    setBusyStatus(status);
    try {
      const updated = await api("PATCH /api/sectors/lead-forms/submissions/:id", {
        params: { id: recordId },
        body: { status },
      });
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      notify(`Lead marked as ${STATUS_META[status].label.toLowerCase()}.`, "ok");
    } catch (cause) {
      notify(errorMessage(cause), "err");
    } finally {
      setBusyStatus(null);
    }
  };

  const sendTestLead = async () => {
    if (readOnly) return;
    setSendingTest(true);
    try {
      const res = await api("POST /api/sectors/lead-forms/submit", {
        body: {
          name: "Test Inquiry",
          email: "ops-test@example.com",
          company: "Sektor Verification",
          phone: "+62 812 0000 1234",
          subject: "Live Lead Forms Verification",
          message: "Automated test submission triggered directly from the Lead Forms Admin Inbox.",
          sourcePath: `/admin/sector/${slug}`,
        },
      });
      notify(`Test lead received (${res.id.slice(0, 8)})${res.webhookDelivered ? " · Webhook delivered" : ""}.`, "ok");
      await Promise.all([
        loadInbox(),
        admin?.reloadSectors(),
        admin?.reloadModules(),
      ]);
      window.dispatchEvent(new CustomEvent("sektor:sector-records-changed", { detail: { slug } }));
      setSelectedId(res.id);
    } catch (cause) {
      notify(errorMessage(cause), "err");
    } finally {
      setSendingTest(false);
    }
  };

  const saveWebhook = async () => {
    if (readOnly) return;
    setSavingConfig(true);
    try {
      const trimmed = webhookUrl.trim();
      const updated = await api("PATCH /api/sectors/install/:slug", {
        params: { slug },
        body: { config: { ...config, webhookUrl: trimmed } },
      });
      setConfig(updated.config);
      setWebhookUrl(typeof updated.config.webhookUrl === "string" ? updated.config.webhookUrl : "");
      notify("Lead Forms webhook configuration saved.", "ok");
    } catch (cause) {
      notify(errorMessage(cause), "err");
    } finally {
      setSavingConfig(false);
    }
  };

  const rateLimitPerMin = typeof config.rateLimitPerMin === "number" ? config.rateLimitPerMin : 10;
  const honeypotField = typeof config.honeypotField === "string" ? config.honeypotField : "website";

  const embedSnippet = `<form id="sektor-lead-form">
  <input name="name" required placeholder="Your name" />
  <input name="email" type="email" required placeholder="you@company.com" />
  <input name="company" placeholder="Company" />
  <input name="subject" placeholder="Subject" />
  <textarea name="message" required placeholder="How can we help?"></textarea>
  <!-- Honeypot anti-spam field: keep hidden from real visitors -->
  <input name="${honeypotField}" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px" />
  <button type="submit">Send inquiry</button>
</form>
<script>
document.getElementById("sektor-lead-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  body.sourcePath = location.pathname;
  const res = await fetch("/api/sectors/lead-forms/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) e.target.reset();
});
</script>`;

  if (loading) return <Skeleton className="h-96" />;
  if (error) return <ErrorState message={error} onRetry={() => void loadInbox()} />;

  return (
    <div className="grid gap-6" data-testid="lead-forms-admin-panel">
      {/* Top Action & Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter submissions">
          {(["all", "new", "replied", "archived"] as const).map((statusKey) => (
            <button
              key={statusKey}
              type="button"
              role="tab"
              aria-selected={filter === statusKey}
              data-testid={`lead-filter-${statusKey}`}
              onClick={() => setFilter(statusKey)}
              className="chip min-h-8 px-3"
            >
              <span className="capitalize">{statusKey}</span>
              <span className="num opacity-75">{counts[statusKey]}</span>
            </button>
          ))}
        </div>
        <SearchInput value={query} onChange={setQuery} label="Search leads" className="w-full sm:w-64" />
        <div className="ml-auto flex items-center gap-2">
          {!readOnly && (
            <Button
              variant="primary"
              icon={Send}
              busy={sendingTest}
              testId="send-test-lead-btn"
              onClick={() => void sendTestLead()}
            >
              Send Test Lead
            </Button>
          )}
        </div>
      </div>

      {/* Submission Inbox Master-Detail */}
      {filtered.length === 0 ? (
        <Empty
          icon={Inbox}
          title={records.length === 0 ? "No lead submissions yet" : "No leads match this filter"}
          body={
            records.length === 0
              ? "Click Send Test Lead to verify the live POST /api/sectors/lead-forms/submit pipeline right now."
              : "Try switching status tabs or clearing the search box."
          }
        >
          {records.length === 0 && !readOnly && (
            <Button variant="primary" icon={Send} busy={sendingTest} onClick={() => void sendTestLead()}>
              Send Test Lead
            </Button>
          )}
        </Empty>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          {/* Submission List */}
          <div className="card max-h-[34rem] divide-y divide-line overflow-y-auto" role="listbox" aria-label="Lead submissions">
            {filtered.map(({ record, lead }) => {
              const selected = activeItem?.record.id === record.id;
              const meta = STATUS_META[lead.leadStatus];
              return (
                <button
                  key={record.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`lead-row-${record.id}`}
                  onClick={() => setSelectedId(record.id)}
                  className={cx(
                    "flex w-full flex-col gap-1.5 px-4 py-3.5 text-left transition-colors",
                    selected ? "adm-nav-active" : "hover:bg-raised/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[0.875rem] font-semibold text-ink">{lead.name}</span>
                    <Badge tone={meta.tone} icon={meta.icon}>{meta.label}</Badge>
                  </div>
                  <p className="truncate text-xs font-medium text-soft">{lead.subject}</p>
                  <div className="flex items-center justify-between gap-2 text-2xs text-dim">
                    <span className="truncate">{lead.company || lead.email}</span>
                    <span className="shrink-0">{timeAgo(record.updatedAt)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Submission Detail */}
          {activeItem && (
            <Panel
              title={activeItem.lead.subject}
              note={
                <Badge tone={STATUS_META[activeItem.lead.leadStatus].tone} icon={STATUS_META[activeItem.lead.leadStatus].icon}>
                  {STATUS_META[activeItem.lead.leadStatus].label}
                </Badge>
              }
              testId="lead-detail-pane"
              action={
                !readOnly ? (
                  <div className="flex flex-wrap gap-1.5">
                    {activeItem.lead.leadStatus !== "new" && (
                      <Button
                        size="sm"
                        variant="plain"
                        icon={MailOpen}
                        busy={busyStatus === "new"}
                        onClick={() => void updateStatus(activeItem.record.id, "new")}
                      >
                        Mark New
                      </Button>
                    )}
                    {activeItem.lead.leadStatus !== "replied" && (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={CheckCircle2}
                        busy={busyStatus === "replied"}
                        testId="lead-mark-replied"
                        onClick={() => void updateStatus(activeItem.record.id, "replied")}
                      >
                        Mark Replied
                      </Button>
                    )}
                    {activeItem.lead.leadStatus !== "archived" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Archive}
                        busy={busyStatus === "archived"}
                        testId="lead-mark-archived"
                        onClick={() => void updateStatus(activeItem.record.id, "archived")}
                      >
                        Archive
                      </Button>
                    )}
                  </div>
                ) : undefined
              }
            >
              <dl className="grid gap-3 rounded-lg border border-line bg-well p-3.5 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-dim">Sender</dt>
                  <dd className="mt-0.5 font-medium text-ink">{activeItem.lead.name}</dd>
                </div>
                <div>
                  <dt className="text-dim">Email</dt>
                  <dd className="mt-0.5">
                    <a href={`mailto:${activeItem.lead.email}`} className="num text-accent underline underline-offset-2">
                      {activeItem.lead.email}
                    </a>
                  </dd>
                </div>
                {activeItem.lead.company && (
                  <div>
                    <dt className="text-dim">Company</dt>
                    <dd className="mt-0.5 text-ink">{activeItem.lead.company}</dd>
                  </div>
                )}
                {activeItem.lead.phone && (
                  <div>
                    <dt className="text-dim">Phone / WhatsApp</dt>
                    <dd className="num mt-0.5 flex items-center gap-1.5 text-ink">
                      <Phone size={12} className="text-dim" aria-hidden />
                      {activeItem.lead.phone}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="text-dim">Source Page</dt>
                  <dd className="num mt-0.5 text-soft">{activeItem.lead.sourcePath}</dd>
                </div>
                <div>
                  <dt className="text-dim">Received</dt>
                  <dd className="mt-0.5 text-soft">{timeAgo(activeItem.record.updatedAt)}</dd>
                </div>
              </dl>

              <div className="mt-4 rounded-lg border border-line bg-card p-4">
                <p className="mb-1.5 text-2xs font-semibold tracking-wider text-dim uppercase">Message</p>
                <p className="text-sm leading-6 whitespace-pre-wrap text-ink">{activeItem.lead.message}</p>
              </div>
            </Panel>
          )}
        </div>
      )}

      {/* Webhook Settings + Copyable Embed Snippet */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title="Webhook & Spam Protection"
          note={
            <span className="flex flex-wrap gap-1.5">
              <Badge tone="ok" icon={ShieldCheck}>Honeypot Active ({honeypotField})</Badge>
              <Badge tone="info" icon={Sparkles}>Rate Limit: {plural(rateLimitPerMin, "req")}/min</Badge>
            </span>
          }
        >
          <div className="grid gap-4">
            <Field
              label="Webhook Forwarding URL"
              id="lead-webhook-url"
              hint="HTTPS-only with SSRF protection. Private IPs, localhost, loopback, and link-local hosts are blocked server-side."
            >
              <div className="flex flex-wrap gap-2">
                <input
                  id="lead-webhook-url"
                  type="url"
                  className="input num flex-1"
                  disabled={readOnly}
                  placeholder="https://hooks.example.com/sektor-leads"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                />
                {!readOnly && (
                  <Button
                    variant="primary"
                    icon={Webhook}
                    busy={savingConfig}
                    testId="lead-save-webhook"
                    onClick={() => void saveWebhook()}
                  >
                    Save
                  </Button>
                )}
              </div>
            </Field>
            <div className="flex items-start gap-2.5 rounded-lg border border-line bg-well p-3 text-xs text-soft">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              <p>
                Every submission is validated against Zod, checked for the hidden <code className="num text-ink">{honeypotField}</code> field (400 on bot fills), throttled via sliding-window rate limit (429), and forwarded with a 5-second timeout.
              </p>
            </div>
          </div>
        </Panel>

        <Panel
          title="Public Form Snippet"
          note={<Badge tone="plain" icon={Code2}>POST /api/sectors/lead-forms/submit</Badge>}
          action={<CopyButton text={embedSnippet} label="Copy snippet" />}
        >
          <pre
            tabIndex={0}
            data-testid="lead-forms-snippet"
            className="well overflow-x-hidden p-3.5 font-mono text-2xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink"
          >
            {embedSnippet}
          </pre>
        </Panel>
      </div>
    </div>
  );
}

export default LeadFormsAdminPanel;
