/** The five tool definitions agents see. Input schemas come straight from the shared contract. */
import { estimateTokens, MCP_TOOLS, mcpInputs, type McpToolName } from "@sektor/core";
import { z } from "zod";

const DESCRIPTIONS: Record<McpToolName, string> = {
  site_brief: "Summary of the whole site in at most 380 tokens. Call it first.",
  cms_read: "Read one target: a page, section, post, record, fact, theme or schema. Returns the _rev that cms_patch needs.",
  cms_patch: "Change a page, theme, post or record with RFC 6902 ops. Send the _rev you read. Use dryRun to preview; publish makes it live. To create a page, post or record, send _rev 0 and one add op at path \"\".",
  cms_verify: "Run the publishing checks on a page, the theme or the whole site.",
  cms_memory: "Decisions, facts, branches, change history with rollback, open alerts and module settings.",
};

function inputSchema(name: McpToolName): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(mcpInputs[name], { io: "input" });
  return schema;
}

export const TOOL_DEFINITIONS = MCP_TOOLS.map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: inputSchema(name),
  annotations: {
    readOnlyHint: !["cms_patch", "cms_memory"].includes(name),
    destructiveHint: ["cms_patch", "cms_memory"].includes(name),
    openWorldHint: false,
  },
}));

let cost: number | undefined;
/** Tokens the tool list takes up in an agent's context. */
export const toolListTokens = (): number => (cost ??= estimateTokens(JSON.stringify(TOOL_DEFINITIONS)));
