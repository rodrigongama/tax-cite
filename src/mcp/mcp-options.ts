import type { McpModuleOptions } from '@nestjs/mcp';
import { type Client, scopesOf } from '../auth/client.js';
import { TOOL_SCOPES, type ToolName } from '../tools/tool-definitions.js';

/** Reported to clients; raise it when a tool's name, input or meaning changes. */
export const MCP_SERVER_VERSION = '1.1.0';

export const MCP_SERVER_INSTRUCTIONS = `TaxCite reads Brazilian tax law (the CTN, LC 214/2025 and LC 227/2026, text in force) and the documents of a tax review: service contracts and NFS-e invoices. Answer only from what the tools return and cite the provision behind each claim; when the tools do not cover a question, say so. Every result is a draft for a person to review, not legal advice.`;

/**
 * The server's options, for the HTTP endpoint and the stdio server alike.
 * `filter` shows each caller only the tools its scopes allow: the key the
 * endpoint's route authenticated, or the scopes of a caller without one
 * (always the case over stdio).
 */
export function mcpServerOptions(): McpModuleOptions {
  return {
    name: 'taxcite',
    title: 'TaxCite',
    version: MCP_SERVER_VERSION,
    description:
      'Brazilian tax law, service contracts and NFS-e, with citations.',
    instructions: MCP_SERVER_INSTRUCTIONS,
    filter: ({ tools }, serving) => {
      const client =
        (serving.request as { user?: Client | null } | undefined)?.user ?? null;
      const scopes = scopesOf(client);
      return {
        tools: tools.filter((t) =>
          scopes.includes(TOOL_SCOPES[t.name as ToolName]),
        ),
      };
    },
  };
}
