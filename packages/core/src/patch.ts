/** RFC 6902 JSON Patch with exact inverses, RFC 6901 pointers and a structural diff. */
import { PATCH_LIMITS, type JsonPatchOp } from "./contracts";

export type PatchErrorCode = "LIMIT" | "BAD_POINTER" | "FORBIDDEN_KEY" | "NOT_FOUND" | "BAD_OP" | "TEST_FAILED";

export class PatchError extends Error {
  readonly code: PatchErrorCode;
  readonly path: string;
  readonly opIndex: number;
  constructor(code: PatchErrorCode, message: string, path = "", opIndex = -1) {
    super(message);
    this.name = "PatchError";
    this.code = code;
    this.path = path;
    this.opIndex = opIndex;
  }
}

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function escapePointer(token: string): string {
  return token.replaceAll("~", "~0").replaceAll("/", "~1");
}

export function unescapePointer(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** Splits an RFC 6901 pointer into decoded tokens. "" is the whole document. */
export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new PatchError("BAD_POINTER", `Pointer "${pointer}" must start with "/".`, pointer);
  if (/~(?![01])/.test(pointer)) throw new PatchError("BAD_POINTER", `Pointer "${pointer}" has an invalid "~" escape.`, pointer);
  const tokens = pointer.slice(1).split("/").map(unescapePointer);
  for (const token of tokens) {
    if (FORBIDDEN.has(token)) throw new PatchError("FORBIDDEN_KEY", `"${token}" cannot be used in a path.`, pointer);
  }
  return tokens;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const other = Object.keys(b).filter((key) => b[key] !== undefined);
  return keys.length === other.length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

/** Rejects prototype-polluting keys anywhere in a value. */
export function assertSafeValue(value: unknown, path = "", opIndex = -1): void {
  if (Array.isArray(value)) {
    for (const item of value) assertSafeValue(item, path, opIndex);
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN.has(key)) throw new PatchError("FORBIDDEN_KEY", `"${key}" cannot be used as a key.`, path, opIndex);
      assertSafeValue(value[key], path, opIndex);
    }
  }
}

function arrayIndex(token: string, length: number, allowEnd: boolean, path: string): number {
  if (token === "-" && allowEnd) return length;
  if (!/^(?:0|[1-9]\d*)$/.test(token)) throw new PatchError("BAD_POINTER", `"${token}" is not an array index.`, path);
  const index = Number(token);
  if (index > (allowEnd ? length : length - 1)) throw new PatchError("NOT_FOUND", `Nothing exists at ${path}.`, path);
  return index;
}

function child(node: unknown, token: string, path: string): unknown {
  if (Array.isArray(node)) return node[arrayIndex(token, node.length, false, path)];
  if (isPlainObject(node) && Object.hasOwn(node, token)) return node[token];
  throw new PatchError("NOT_FOUND", `Nothing exists at ${path || "the document root"}.`, path);
}

/** Reads the value at a pointer; throws PatchError when it does not exist. */
export function getPointer(doc: unknown, pointer: string): unknown {
  return parsePointer(pointer).reduce<unknown>((node, token) => child(node, token, pointer), doc);
}

export function hasPointer(doc: unknown, pointer: string): boolean {
  try {
    getPointer(doc, pointer);
    return true;
  } catch {
    return false;
  }
}

interface Root { doc: unknown }
interface Slot { parent: Record<string, unknown> | unknown[]; token: string; prefix: string }

function locate(root: Root, path: string): Slot | null {
  const tokens = parsePointer(path);
  const token = tokens.pop();
  if (token === undefined) return null;
  const parent = tokens.reduce<unknown>((node, part) => child(node, part, path), root.doc);
  if (!Array.isArray(parent) && !isPlainObject(parent)) throw new PatchError("NOT_FOUND", `Nothing exists at ${path}.`, path);
  return { parent, token, prefix: path.slice(0, path.lastIndexOf("/")) };
}

/** Each primitive mutates `root` and returns the ops that undo it. */
function addAt(root: Root, path: string, value: unknown): JsonPatchOp[] {
  const slot = locate(root, path);
  if (!slot) {
    const before = root.doc;
    root.doc = value;
    return [{ op: "replace", path: "", value: before }];
  }
  if (Array.isArray(slot.parent)) {
    const index = arrayIndex(slot.token, slot.parent.length, true, path);
    slot.parent.splice(index, 0, value);
    return [{ op: "remove", path: `${slot.prefix}/${index}` }];
  }
  const undo: JsonPatchOp = Object.hasOwn(slot.parent, slot.token)
    ? { op: "replace", path, value: slot.parent[slot.token] }
    : { op: "remove", path };
  slot.parent[slot.token] = value;
  return [undo];
}

function removeAt(root: Root, path: string): { value: unknown; undo: JsonPatchOp[] } {
  const slot = locate(root, path);
  if (!slot) {
    const value = root.doc;
    root.doc = null;
    return { value, undo: [{ op: "replace", path: "", value }] };
  }
  const value = child(slot.parent, slot.token, path);
  if (Array.isArray(slot.parent)) slot.parent.splice(Number(slot.token), 1);
  else delete slot.parent[slot.token];
  return { value, undo: [{ op: "add", path, value }] };
}

function replaceAt(root: Root, path: string, value: unknown): JsonPatchOp[] {
  const slot = locate(root, path);
  const before = slot ? child(slot.parent, slot.token, path) : root.doc;
  if (!slot) root.doc = value;
  else if (Array.isArray(slot.parent)) slot.parent[Number(slot.token)] = value;
  else slot.parent[slot.token] = value;
  return [{ op: "replace", path, value: before }];
}

function applyOp(root: Root, op: JsonPatchOp): JsonPatchOp[] {
  switch (op.op) {
    case "add":
      return addAt(root, op.path, structuredClone(op.value));
    case "replace":
      return replaceAt(root, op.path, structuredClone(op.value));
    case "remove":
      return removeAt(root, op.path).undo;
    case "test":
      if (!deepEqual(getPointer(root.doc, op.path), op.value)) {
        throw new PatchError("TEST_FAILED", `The value at ${op.path || "the document root"} is not the expected one.`, op.path);
      }
      return [];
    case "copy":
      return addAt(root, op.path, structuredClone(getPointer(root.doc, op.from)));
    case "move": {
      if (op.from === op.path) {
        getPointer(root.doc, op.from);
        return [];
      }
      if (op.path.startsWith(`${op.from}/`)) throw new PatchError("BAD_OP", "A value cannot be moved inside itself.", op.path);
      const removed = removeAt(root, op.from);
      const undoAdd = addAt(root, op.path, removed.value);
      const first = undoAdd[0];
      return first?.op === "remove"
        ? [{ op: "move", from: first.path, path: op.from }]
        : [...undoAdd, ...removed.undo];
    }
  }
}

export interface PatchOutcome<T> { doc: T; reverseOps: JsonPatchOp[] }

/**
 * Applies ops atomically to a copy of `doc`. `reverseOps` applied to the result restores `doc` exactly.
 * Pass `limits: false` only for trusted ops such as stored reverse ops.
 */
export function applyPatch<T = unknown>(doc: unknown, ops: readonly JsonPatchOp[], options: { limits?: boolean } = {}): PatchOutcome<T> {
  if (options.limits !== false) {
    if (ops.length > PATCH_LIMITS.maxOps) throw new PatchError("LIMIT", `A patch may hold at most ${PATCH_LIMITS.maxOps} operations.`);
    if (new TextEncoder().encode(JSON.stringify(ops)).byteLength > PATCH_LIMITS.maxBytes) {
      throw new PatchError("LIMIT", `A patch may be at most ${PATCH_LIMITS.maxBytes / 1024} KB.`);
    }
  }
  const root: Root = { doc: structuredClone(doc) };
  const undo: JsonPatchOp[][] = [];
  ops.forEach((op, index) => {
    try {
      if (op.op === "add" || op.op === "replace" || op.op === "test") {
        if (op.value === undefined) throw new PatchError("BAD_OP", `"${op.op}" needs a value.`, op.path);
        assertSafeValue(op.value, op.path);
      }
      // Cloned at once: later ops may mutate the very objects an undo op captured.
      undo.push(structuredClone(applyOp(root, op)));
    } catch (error) {
      if (error instanceof PatchError) throw new PatchError(error.code, `Operation ${index + 1}: ${error.message}`, error.path, index);
      throw error;
    }
  });
  return { doc: root.doc as T, reverseOps: undo.reverse().flat() };
}

/**
 * Undoes `ops` on a document that may have moved on since. Returns null when a later edit touched the same
 * values, so a rollback either removes exactly that change or does nothing.
 */
export function revertPatch(current: unknown, ops: readonly JsonPatchOp[], reverseOps: readonly JsonPatchOp[]): { doc: unknown } | null {
  try {
    const before = applyPatch(current, reverseOps, { limits: false }).doc;
    const replayed = applyPatch(before, ops, { limits: false }).doc;
    return deepEqual(replayed, current) ? { doc: before } : null;
  } catch (error) {
    if (error instanceof PatchError) return null;
    throw error;
  }
}

function idList(items: unknown[]): string[] | null {
  const ids: string[] = [];
  for (const item of items) {
    if (!isPlainObject(item) || typeof item.id !== "string") return null;
    ids.push(item.id);
  }
  return new Set(ids).size === ids.length ? ids : null;
}

function diffArrays(before: unknown[], after: unknown[], path: string, ops: JsonPatchOp[]): void {
  const beforeIds = idList(before);
  const afterIds = idList(after);
  if (beforeIds && afterIds && before.length > 0 && after.length > 0) {
    const working = before.map((item, i) => ({ id: beforeIds[i] ?? "", item }));
    for (let i = working.length - 1; i >= 0; i--) {
      if (!afterIds.includes(working[i]?.id ?? "")) {
        ops.push({ op: "remove", path: `${path}/${i}` });
        working.splice(i, 1);
      }
    }
    after.forEach((item, i) => {
      const id = afterIds[i] ?? "";
      const at = working.findIndex((entry) => entry.id === id);
      if (at === -1) {
        ops.push({ op: "add", path: `${path}/${i}`, value: item });
        working.splice(i, 0, { id, item });
      } else if (at !== i) {
        ops.push({ op: "move", from: `${path}/${at}`, path: `${path}/${i}` });
        working.splice(i, 0, ...working.splice(at, 1));
      }
    });
    after.forEach((item, i) => diffInto(working[i]?.item, item, `${path}/${i}`, ops));
    return;
  }
  let head = 0;
  while (head < before.length && head < after.length && deepEqual(before[head], after[head])) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && deepEqual(before[before.length - 1 - tail], after[after.length - 1 - tail])) tail++;
  const oldCount = before.length - head - tail;
  const newCount = after.length - head - tail;
  for (let i = 0; i < Math.min(oldCount, newCount); i++) diffInto(before[head + i], after[head + i], `${path}/${head + i}`, ops);
  for (let i = oldCount - 1; i >= newCount; i--) ops.push({ op: "remove", path: `${path}/${head + i}` });
  for (let i = oldCount; i < newCount; i++) ops.push({ op: "add", path: `${path}/${head + i}`, value: after[head + i] });
}

function diffInto(before: unknown, after: unknown, path: string, ops: JsonPatchOp[]): void {
  if (deepEqual(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    diffArrays(before, after, path, ops);
  } else if (isPlainObject(before) && isPlainObject(after)) {
    for (const key of Object.keys(before)) {
      if (before[key] !== undefined && after[key] === undefined) ops.push({ op: "remove", path: `${path}/${escapePointer(key)}` });
    }
    for (const key of Object.keys(after)) {
      if (after[key] === undefined) continue;
      const at = `${path}/${escapePointer(key)}`;
      if (before[key] === undefined) ops.push({ op: "add", path: at, value: after[key] });
      else diffInto(before[key], after[key], at, ops);
    }
  } else {
    ops.push({ op: "replace", path, value: after });
  }
}

/** Ops that turn `before` into `after`. Lists of objects with unique `id`s are matched by id. */
export function diffJson(before: unknown, after: unknown): JsonPatchOp[] {
  const ops: JsonPatchOp[] = [];
  diffInto(before, after, "", ops);
  return structuredClone(ops);
}
