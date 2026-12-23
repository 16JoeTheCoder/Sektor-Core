/** Deterministic three-way merge of JSON documents, expressed as a JSON Patch against "ours". */
import type { JsonPatchOp, MergeConflict } from "./contracts";
import { deepEqual, diffJson, escapePointer, isPlainObject } from "./patch";

export interface MergeOutcome<T> { merged: T; ops: JsonPatchOp[]; conflicts: MergeConflict[] }
export type MergeStrategy = "ours" | "theirs";

interface Identified { id: string }
function identified(value: unknown): value is (Identified & Record<string, unknown>)[] {
  return Array.isArray(value) && value.every((item) => isPlainObject(item) && typeof item.id === "string")
    && new Set(value.map((item: Identified) => item.id)).size === value.length;
}

function mergeValue(base: unknown, ours: unknown, theirs: unknown, path: string, strategy: MergeStrategy, conflicts: MergeConflict[]): unknown {
  if (deepEqual(ours, theirs) || deepEqual(base, theirs)) return ours;
  if (deepEqual(base, ours)) return theirs;
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    const from = isPlainObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
      const value = mergeValue(from[key], ours[key], theirs[key], `${path}/${escapePointer(key)}`, strategy, conflicts);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (identified(ours) && identified(theirs) && identified(base ?? [])) {
    return mergeList((base ?? []) as (Identified & Record<string, unknown>)[], ours, theirs, path, strategy, conflicts);
  }
  conflicts.push({ path, base, ours, theirs });
  return strategy === "ours" ? ours : theirs;
}

/** Lists with ids (sections) merge per id, so edits to different sections never collide. */
function mergeList(base: Identified[], ours: Identified[], theirs: Identified[], path: string, strategy: MergeStrategy, conflicts: MergeConflict[]): unknown[] {
  const find = (list: Identified[], id: string) => list.find((item) => item.id === id);
  const common = (list: Identified[]) => list.map((item) => item.id).filter((id) => find(base, id) && find(ours, id) && find(theirs, id));
  const [oldOrder, ourOrder, theirOrder] = [common(base), common(ours), common(theirs)];
  let lead: MergeStrategy = "ours";
  if (!deepEqual(ourOrder, theirOrder) && !deepEqual(oldOrder, theirOrder)) {
    if (deepEqual(oldOrder, ourOrder)) lead = "theirs";
    else {
      conflicts.push({ path, base: oldOrder, ours: ourOrder, theirs: theirOrder });
      lead = strategy;
    }
  }
  const [first, second] = lead === "ours" ? [ours, theirs] : [theirs, ours];
  const order = first.map((item) => item.id);
  second.forEach((item, i) => {
    if (order.includes(item.id)) return;
    const before = second.slice(0, i).map((entry) => entry.id).reverse().find((id) => order.includes(id));
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, item.id);
  });
  return order.flatMap((id) => {
    const at = ours.some((item) => item.id === id) ? ours.findIndex((item) => item.id === id) : theirs.findIndex((item) => item.id === id);
    const value = mergeValue(find(base, id), find(ours, id), find(theirs, id), `${path}/${at}`, strategy, conflicts);
    return value === undefined ? [] : [value];
  });
}

/**
 * Merges `theirs` (the branch) into `ours` (the current draft). Conflicting paths keep the side named by
 * `strategy`, and are always reported so a caller without a strategy can refuse the merge.
 */
export function mergeThreeWay<T>(base: T, ours: T, theirs: T, strategy: MergeStrategy = "ours"): MergeOutcome<T> {
  const conflicts: MergeConflict[] = [];
  const merged = structuredClone(mergeValue(base, ours, theirs, "", strategy, conflicts)) as T;
  return { merged, ops: diffJson(ours, merged), conflicts };
}
