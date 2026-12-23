import type { Props } from "@sektor/core";

const decode = (part: string) => part.replace(/~1/g, "/").replace(/~0/g, "~");
export const encode = (part: string) => part.replace(/~/g, "~0").replace(/\//g, "~1");
const split = (pointer: string) => pointer.split("/").slice(1).map(decode);

export function getAt(root: unknown, pointer: string): unknown {
  let current: unknown = root;
  for (const part of split(pointer)) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function write(node: unknown, parts: string[], value: unknown): unknown {
  const [head, ...tail] = parts;
  if (head === undefined) return value;
  if (Array.isArray(node)) {
    const copy: unknown[] = [...node];
    copy[Number(head)] = write(copy[Number(head)], tail, value);
    return copy;
  }
  const record = typeof node === "object" && node !== null ? (node as Record<string, unknown>) : {};
  return { ...record, [head]: write(record[head], tail, value) };
}
/** Immutable write. Missing objects along the way are created. */
export const setAt = (root: Props, pointer: string, value: unknown): Props => write(root, split(pointer), value) as Props;

/** Keeps fact bindings attached to their array items when items move. `order[next] = previous index`. */
export function remapBindings(bindings: Record<string, string>, arrayPointer: string, order: (number | null)[]): Record<string, string> {
  const prefix = `${arrayPointer}/`;
  const next: Record<string, string> = {};
  for (const [pointer, key] of Object.entries(bindings)) {
    if (!pointer.startsWith(prefix)) { next[pointer] = key; continue; }
    const [index = "", ...rest] = pointer.slice(prefix.length).split("/");
    const moved = order.indexOf(Number(index));
    if (moved >= 0) next[[arrayPointer, moved, ...rest].join("/")] = key;
  }
  return next;
}
