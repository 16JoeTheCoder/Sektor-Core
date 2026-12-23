/** Causal snapshots: the ops of each change together with the ops that undo it. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { estimateTokens, type FieldChange, type JsonPatchOp, type SnapshotRecord } from "@sektor/core";
import { newId, now, parse } from "./db";

export interface SnapshotInput {
  target: string; label: string; author: string; ops: JsonPatchOp[]; reverseOps: JsonPatchOp[]; changes: FieldChange[];
  revBefore: number; revAfter: number; scoreBefore?: number | null; scoreAfter?: number | null;
  /** The whole document, used to estimate what sending it back would have cost. */
  document: unknown;
}

export const tokensSaved = (document: unknown, ops: JsonPatchOp[]) =>
  Math.max(0, estimateTokens(JSON.stringify(document) ?? "") - estimateTokens(JSON.stringify(ops)));

/** The insert belongs in the same batch as the change it describes. */
export function snapshotStatement(env: Env, input: SnapshotInput): { id: string; saved: number; statement: D1PreparedStatement } {
  const id = newId("snap");
  const saved = tokensSaved(input.document, input.ops);
  const statement = env.DB.prepare(`INSERT INTO sektor_snapshots (id, target, label, author, ops, reverse_ops, changes, rev_before, rev_after, score_before, score_after, tokens_saved, sample, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, ?13)`).bind(
    id, input.target, input.label.slice(0, 80), input.author, JSON.stringify(input.ops), JSON.stringify(input.reverseOps), JSON.stringify(input.changes),
    input.revBefore, input.revAfter, input.scoreBefore ?? null, input.scoreAfter ?? null, saved, now());
  return { id, saved, statement };
}

export interface SnapshotRow {
  id: string; target: string; label: string; author: string; ops: string; reverse_ops: string; changes: string; rev_before: number; rev_after: number;
  score_before: number | null; score_after: number | null; tokens_saved: number; rolled_back_at: string | null; created_at: string;
}
export const toSnapshot = (row: SnapshotRow): SnapshotRecord => ({
  id: row.id, target: row.target, label: row.label, author: row.author, ops: parse(row.ops), reverseOps: parse(row.reverse_ops), changes: parse(row.changes),
  revBefore: row.rev_before, revAfter: row.rev_after, scoreBefore: row.score_before, scoreAfter: row.score_after, tokensSaved: row.tokens_saved,
  rolledBackAt: row.rolled_back_at, createdAt: row.created_at,
});

export async function listSnapshots(env: Env, limit = 50): Promise<SnapshotRecord[]> {
  const { results } = await env.DB.prepare("SELECT * FROM sektor_snapshots ORDER BY created_at DESC LIMIT ?1").bind(limit).all<SnapshotRow>();
  return results.map(toSnapshot);
}
