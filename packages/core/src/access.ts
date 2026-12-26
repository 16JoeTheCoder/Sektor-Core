/**
 * v2.4.0 access policy: one function decides every backlog, memory, knowledge and direct-upgrade permission, so the
 * REST routes, the Operator tool handlers and the retrieval filter can never disagree. Pure: safe in Worker and browser.
 */
import type { MemoryScopeInput, Role, TokenScope, UserCap } from "./contracts";
import { USER_CAPS } from "./contracts";

export interface AccessPrincipal {
  kind: "user" | "token";
  id: string;
  role: Role;
  caps?: readonly UserCap[];
  /** Set on every in-process Operator call: the agent never inherits a human's shared-scope or review powers. */
  actor?: "human" | "agent";
  /** Token scopes (tokens only). */
  scopes?: readonly TokenScope[];
  /** Personal tokens act as this user; site tokens have none. */
  ownerUserId?: string | null;
}

export type AccessAction =
  | "np.read" | "np.submit" | "np.comment" | "np.comment_private_read" | "np.vote" | "np.upload_evidence"
  | "np.triage" | "np.rank" | "np.edit_plan" | "np.propose_plan" | "np.export_brief" | "np.mark_shipped"
  | "mem.read" | "mem.write" | "mem.propose" | "mem.approve" | "mem.delete"
  | "kb.read" | "kb.admin" | "caps.grant" | "upgrade.direct";

export interface AccessResource {
  /** Memory scope key (`org`, `role:editor`, `user:usr_1`). */
  scope?: string;
  /** Author of the memory note or item being changed. */
  authorId?: string;
  /** The turn saw untrusted text, so every agent write needs a human approval. */
  tainted?: boolean;
}

export interface AccessDecision { ok: boolean; reason?: string; /** The write is allowed only as a proposal. */ proposeOnly?: boolean; needsApproval?: boolean }

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
const allow = (): AccessDecision => ({ ok: true });
const deny = (reason: string): AccessDecision => ({ ok: false, reason });

export function hasCap(p: AccessPrincipal, cap: UserCap): boolean {
  if (p.kind !== "user" && !p.ownerUserId) return false;
  return p.role === "owner" || Boolean(p.caps?.includes(cap));
}

const isAgent = (p: AccessPrincipal) => p.actor === "agent";
const isHumanUser = (p: AccessPrincipal) => p.kind === "user" && !isAgent(p);
/** The user a principal speaks for: the signed-in user, or the owner of a personal token. */
export function principalUserId(p: AccessPrincipal): string | null {
  if (p.kind === "user") return p.id;
  return p.ownerUserId ?? null;
}
function tokenHas(p: AccessPrincipal, scope: TokenScope): boolean {
  if (p.kind !== "token") return true;
  return Boolean(p.scopes?.includes(scope)) || (scope !== "kb:read" && scope !== "backlog:write" ? false : Boolean(p.scopes?.includes("admin:write")));
}

/** Scope keys this principal may read, used as the SQL and vector filter before anything is ranked. */
export function readableScopes(p: AccessPrincipal): string[] {
  // Site tokens: kb:read or the MCP scope reads org notes (v2.3 agents kept reading decisions). Personal tokens need kb:read.
  if (p.kind === "token" && !p.ownerUserId) return tokenHas(p, "kb:read") || Boolean(p.scopes?.includes("mcp:tools:sektor")) ? ["org"] : [];
  if (p.kind === "token" && !tokenHas(p, "kb:read")) return [];
  const rank = ROLE_RANK[p.role];
  const out = ["org"];
  for (const role of ["viewer", "editor", "owner"] as const) if (ROLE_RANK[role] <= rank) out.push(`role:${role}`);
  const uid = principalUserId(p);
  // Personal tokens never read private user memory: an outside AI only sees what the person shares with the team.
  if (uid && p.kind === "user") out.push(`user:${uid}`);
  for (const cap of USER_CAPS) if (hasCap(p, cap)) out.push(`cap:${cap}`);
  return out;
}

/** Turns what a caller names into the stored scope key. */
export function scopeKeyFor(p: AccessPrincipal, input: MemoryScopeInput): string {
  if (input === "user") {
    const uid = principalUserId(p);
    return uid ? `user:${uid}` : "org";
  }
  return input;
}

export function canReadScope(p: AccessPrincipal, scope: string): boolean {
  return readableScopes(p).includes(scope);
}

export function canDo(p: AccessPrincipal, action: AccessAction, res: AccessResource = {}): AccessDecision {
  const agent = isAgent(p);
  const tainted = Boolean(res.tainted) && agent;
  switch (action) {
    case "np.read":
      return p.kind === "token" && !tokenHas(p, "backlog:write") ? deny("This token needs the backlog:write scope.") : allow();
    case "np.submit": case "np.comment": case "np.vote": case "np.upload_evidence":
      if (p.kind === "token" && !tokenHas(p, "backlog:write")) return deny("This token needs the backlog:write scope.");
      if (action === "np.upload_evidence" && p.kind === "token") return deny("Screenshots come from signed-in users only.");
      return tainted ? { ok: true, needsApproval: true } : allow();
    case "np.comment_private_read":
      // Reviewer-only notes: the item's author does not see them, so reviewers can discuss a report frankly.
      return hasCap(p, "backlog.review") && !agent ? allow() : deny("Private comments are for reviewers.");
    case "np.triage": case "np.rank": case "np.edit_plan":
      if (agent) return deny("The agent can propose but never triages, ranks or edits the plan directly.");
      return isHumanUser(p) && hasCap(p, "backlog.review") ? allow() : deny("Only reviewers can do this.");
    case "np.propose_plan":
      if (p.kind === "token") return deny("Plan edits come from people or the in-app agent.");
      return tainted ? { ok: true, needsApproval: true } : allow();
    case "np.export_brief": case "np.mark_shipped":
      if (agent) return deny("Only a maintainer can export a brief or mark items shipped.");
      return isHumanUser(p) && hasCap(p, "code.maintain") ? allow() : deny("Only maintainers can do this.");
    case "mem.read":
      return res.scope && canReadScope(p, res.scope) ? allow() : deny("You cannot read that memory.");
    case "mem.write": {
      const scope = res.scope ?? "";
      if (p.kind === "token") return { ok: true, proposeOnly: true };
      if (scope.startsWith("user:")) {
        if (scope !== `user:${p.id}`) return deny("You can only write your own memory.");
        return tainted ? { ok: true, needsApproval: true } : allow();
      }
      if (scope === "org" || scope.startsWith("role:")) {
        if (agent) return { ok: true, proposeOnly: true };
        return hasCap(p, "memory.curate") ? allow() : { ok: true, proposeOnly: true };
      }
      return deny("Unknown memory scope.");
    }
    case "mem.propose":
      return p.kind === "user" || (p.kind === "token" && tokenHas(p, "mcp:tools:sektor")) ? allow() : deny("This token cannot propose memory.");
    case "mem.approve":
      return isHumanUser(p) && hasCap(p, "memory.curate") ? allow() : deny("Only curators approve shared memory.");
    case "mem.delete": {
      const scope = res.scope ?? "";
      if (scope === `user:${principalUserId(p)}` && p.kind === "user") return tainted ? { ok: true, needsApproval: true } : allow();
      if (agent) return deny("The agent can only forget your own notes.");
      return isHumanUser(p) && hasCap(p, "memory.curate") ? allow() : deny("Only curators remove shared memory.");
    }
    case "kb.read":
      return readableScopes(p).length > 0 ? allow() : deny("This token needs the kb:read scope.");
    case "kb.admin":
      return isHumanUser(p) && p.role === "owner" ? allow() : deny("Only an owner manages the knowledge index.");
    case "caps.grant":
      return isHumanUser(p) && p.role === "owner" ? allow() : deny("Only a signed-in owner grants capabilities.");
    case "upgrade.direct":
      return isHumanUser(p) && p.role === "owner" ? allow() : deny("Only a signed-in owner can upgrade.");
  }
}
