/** Sektor Operator API: BYOK profiles, the single-turn SSE proxy, sessions, playbooks and turn checkpoints. */
import type { Hono } from "hono";
import type { AppEnv } from "../http";
import { registerProfiles } from "./profiles";
import { registerSessions } from "./sessions";
import { registerStream } from "./stream";
import { registerTools } from "./tools";

export function registerOperator(app: Hono<AppEnv>): void {
  registerProfiles(app);
  registerStream(app);
  registerSessions(app);
  registerTools(app);
}
