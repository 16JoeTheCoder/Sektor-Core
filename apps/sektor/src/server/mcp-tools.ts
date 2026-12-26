/** The five tool definitions agents see. Input schemas come straight from the shared contract. */
import { estimateTokens, MCP_TOOLS, mcpInputs, type McpToolName } from "@sektor/core";
import { z } from "zod";

const DESCRIPTIONS: Record<McpToolName, string> = {
  site_brief: "Summary of the whole site in at most 380 tokens. Call it first.",
  cms_read: "Read one target: a page, section, post, record, fact, theme, schema, stock, or (repo:read) repo_tree / repo_file with path, start, end. Returns the _rev that cms_patch needs.",
  cms_patch: "Change a page, theme, post or record with RFC 6902 ops and the _rev you read; dryRun previews, publish goes live, _rev 0 + add at \"\" creates. Also: add_section (slug, _rev, section), create_sector (sector), stock_adjust (sku, delta), repo_commit (repo:write; message, files, target branch|direct_main).",
  cms_verify: "Run the publishing checks on a page, the theme or the whole site.",
  cms_memory: "Decisions, facts, branches, change history with rollback, open alerts and module settings.",
};

function inputSchema(name: McpToolName): Record<string, unknown> {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(mcpInputs[name], { io: "input" });
  return schema;
}

type ToolDefinition = { name: McpToolName; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, boolean> };
let definitions: ToolDefinition[] | undefined;
/** Built on first use (tools/list or the dashboard), so z.toJSONSchema never runs on a public cold start. */
export const getToolDefinitions = (): ToolDefinition[] => (definitions ??= MCP_TOOLS.map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: inputSchema(name),
  annotations: {
    readOnlyHint: !["cms_patch", "cms_memory"].includes(name),
    destructiveHint: ["cms_patch", "cms_memory"].includes(name),
    openWorldHint: false,
  },
})));

let cost: number | undefined;
/** Tokens the tool list takes up in an agent's context. */
export const toolListTokens = (): number => (cost ??= estimateTokens(JSON.stringify(getToolDefinitions())));
