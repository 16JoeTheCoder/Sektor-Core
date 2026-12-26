/** v2.4.0 connection mode: standalone (no GitHub), cli, or github. Features check the mode, never "is a token saved". */
import type { ConnectionMode } from "@sektor/core";
import { envFlag } from "./secrets";

export async function connectionMode(env: Env): Promise<ConnectionMode> {
  // The mocked GitHub used by the test suites always behaves as a connected repository.
  if (envFlag(env, "SEKTOR_MOCK_GITHUB")) return "github";
  const row = await env.DB.prepare("SELECT connection_mode FROM sektor_updater_config WHERE id = 'default'").first<{ connection_mode: ConnectionMode }>().catch(() => null);
  return row?.connection_mode ?? "standalone";
}

export const codeAccess = async (env: Env): Promise<boolean> => (await connectionMode(env)) === "github";
