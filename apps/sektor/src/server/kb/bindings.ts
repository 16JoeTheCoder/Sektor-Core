/**
 * v2.4.0 optional Workers AI and Vectorize bindings. Typed here, in a core path, rather than in the site-owned
 * env.d.ts, so sites that upgrade core files without taking the new env.d.ts still build.
 */
export interface SektorAiBinding { run(model: string, input: Record<string, unknown>): Promise<unknown> }
export interface SektorVectorsBinding {
  upsert(vectors: { id: string; values: number[]; metadata?: Record<string, string> }[]): Promise<unknown>;
  query(vector: number[], options: { topK: number; filter?: Record<string, unknown>; returnValues?: boolean; returnMetadata?: boolean | "none" | "indexed" | "all" }): Promise<{ matches: { id: string; score: number }[] }>;
  deleteByIds(ids: string[]): Promise<unknown>;
}
/** Bound only when an owner turns meaning search on (SETUP.md, "Knowledge index"). */
export const kbBindings = (env: Env): { AI?: SektorAiBinding; VECTORS?: SektorVectorsBinding } => env as unknown as { AI?: SektorAiBinding; VECTORS?: SektorVectorsBinding };
