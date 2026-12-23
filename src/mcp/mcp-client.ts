import {
  type CallToolResult,
  Client,
  StreamableHTTPClientTransport,
  type Tool,
} from '@modelcontextprotocol/client';
import { jsonSchema } from 'ai';
import type { ToolDefinition } from '../llm/llm-gateway.js';

export interface TaxCiteConnection {
  client: Client;
  /** The tools the server listed for this caller, as it published them. */
  listed: Tool[];
  /** The same tools for `LlmGateway.generateWithTools`, each run through the server. */
  tools: Record<string, ToolDefinition>;
  close(): Promise<void>;
}

/** What a tool result says, for the model: the structured value, else the text. */
export function toolResultValue(result: CallToolResult): unknown {
  const text = result.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
  if (result.isError) return { error: text || 'The tool failed.' };
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * TaxCite as an MCP client sees it: connects to a server (this app's /mcp or
 * any other), lists its tools and turns them into gateway tools, so a model
 * chooses among the definitions exactly as the server publishes them.
 */
export async function connectTaxCite(options: {
  url: string;
  apiKey?: string;
  clientName?: string;
}): Promise<TaxCiteConnection> {
  const client = new Client({
    name: options.clientName ?? 'taxcite-client',
    version: '1.0.0',
  });
  const transport = new StreamableHTTPClientTransport(new URL(options.url), {
    requestInit: options.apiKey
      ? { headers: { authorization: `Bearer ${options.apiKey}` } }
      : undefined,
  });
  await client.connect(transport);
  const { tools: listed } = await client.listTools();
  const tools = Object.fromEntries(
    listed.map((t): [string, ToolDefinition] => [
      t.name,
      {
        description: t.description ?? '',
        inputSchema: jsonSchema(t.inputSchema as never),
        execute: async (input) =>
          toolResultValue(
            (await client.callTool({
              name: t.name,
              arguments: input as Record<string, unknown>,
            })) as CallToolResult,
          ),
      },
    ]),
  );
  return { client, listed, tools, close: () => client.close() };
}
