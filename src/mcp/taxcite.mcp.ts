import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Authenticate, AuthenticationContext } from '@nestjs/authentication';
import { Prompt, ResourceTemplate, Tool } from '@nestjs/mcp';
import { z } from 'zod';
import type { Client } from '../auth/client.js';
import { errorMessage } from '../llm/errors.js';
import { TaxCiteTools } from '../tools/taxcite-tools.service.js';
import {
  type ToolInput,
  type ToolName,
  toolDescriptions,
  toolInputs,
  toolTitles,
} from '../tools/tool-definitions.js';
import { ToolError } from '../tools/tool-error.js';

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

const tool = (name: ToolName, annotations: Record<string, boolean>) => ({
  name,
  title: toolTitles[name],
  description: toolDescriptions[name],
  inputSchema: toolInputs[name],
  annotations,
});

/**
 * TaxCite's tools, resource and prompt over MCP. Each method hands the call to
 * `TaxCiteTools`, which checks the caller's scopes; the definitions come from
 * `tool-definitions.ts`, shared with the gateway and the eval. The global
 * authentication guard also runs on each call, so the class lets callers
 * without a key in, as the endpoint does; scopes decide the rest.
 */
@Authenticate({ optional: true })
@Injectable()
export class TaxCiteMcp {
  private readonly logger = new Logger(TaxCiteMcp.name);

  constructor(
    private readonly tools: TaxCiteTools,
    private readonly auth: AuthenticationContext<Client>,
  ) {}

  @Tool(tool('search_legislation', readOnly))
  search(input: ToolInput<'search_legislation'>) {
    return this.run(() => this.tools.searchLegislation(input, this.auth.user));
  }

  @Tool(tool('lookup_citation', readOnly))
  citation(input: ToolInput<'lookup_citation'>) {
    return this.run(() => this.tools.lookupCitation(input, this.auth.user));
  }

  @Tool(tool('answer_tax_question', readOnly))
  answer(input: ToolInput<'answer_tax_question'>) {
    return this.run(() => this.tools.answerTaxQuestion(input, this.auth.user));
  }

  // Reads PNCP when given a pncpId, so it reaches outside TaxCite.
  @Tool(tool('extract_contract', { readOnlyHint: true, openWorldHint: true }))
  extract(input: ToolInput<'extract_contract'>) {
    return this.run(() => this.tools.extractContract(input, this.auth.user));
  }

  @Tool(tool('read_nfse', readOnly))
  nfse(input: ToolInput<'read_nfse'>) {
    return this.run(() => this.tools.readNfse(input, this.auth.user));
  }

  @Tool(tool('lookup_cnpj', { readOnlyHint: true, openWorldHint: true }))
  cnpj(input: ToolInput<'lookup_cnpj'>) {
    return this.run(() => this.tools.lookupCnpj(input, this.auth.user));
  }

  /** The text of a cited provision, for a client to attach to the context. */
  @ResourceTemplate({
    uriTemplate: 'taxcite://provision/{citation}',
    name: 'provision',
    title: 'Provision of tax law',
    description:
      'The article that holds a cited provision, in force, from the CTN, LC 214/2025 or LC 227/2026. {citation} is the citation, URL-encoded: taxcite://provision/art.%20173%20do%20CTN',
    mimeType: 'text/markdown',
  })
  async provisionResource({ citation }: { citation: string }) {
    // The SDK hands the template variable over as it is in the URI, encoded.
    const text = safeDecode(citation);
    const result = await this.run(() =>
      this.tools.lookupCitation({ citation: text }, this.auth.user),
    );
    const notes = result.citations
      .filter((c) => c.status !== 'found')
      .map(
        (c) => `> ${c.citation}: ${c.status}${'note' in c ? ` ${c.note}` : ''}`,
      );
    return [
      ...notes,
      ...result.articles.map((a) => `## ${a.citation}\n\n${a.text}`),
    ].join('\n\n');
  }

  @Prompt({
    name: 'review_contract',
    title: 'Review a service contract',
    description:
      'A preliminary tax review of a service contract: its fields, the companies, the withheld taxes and the law behind each point, for a person to check.',
    argsSchema: z.object({
      contract: z
        .string()
        .describe(
          'The documentId of an uploaded PDF, or a PNCP control number',
        ),
    }),
  })
  reviewContract({ contract }: { contract: string }) {
    const arg = /^[0-9a-f-]{36}$/i.test(contract)
      ? `documentId "${contract}"`
      : `pncpId "${contract}"`;
    return `Prepare a preliminary tax review of the service contract with ${arg}, in Portuguese.

1. Read it with extract_contract. List the fields in its warnings as points to check by hand.
2. Check each party's CNPJ with lookup_cnpj: registration status, main activity, Simples Nacional.
3. For each withheld tax and each tax clause, find the provision that governs it with search_legislation or lookup_citation, and say whether the contract agrees with it. Cite the provision; when the law is not in TaxCite (state or municipal rules, case law), say so instead of guessing.
4. End with the open points and a note that this is a draft for review, not legal advice.`;
  }

  /** A `ToolError` goes back to the model as the tool's error; anything else is logged and stays internal. */
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ToolError) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof HttpException) throw error;
      this.logger.error(errorMessage(error));
      throw error;
    }
  }
}
