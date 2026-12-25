import { z } from 'zod';

/**
 * The tools TaxCite offers to a model, in one place: the MCP server, the
 * gateway's tool calling and the tool selection eval all read these names,
 * descriptions and input schemas, so what the eval measures is what is
 * published. A description says what the tool is for, when to use it and
 * when to use another one: the model chooses by reading it.
 */
export const TOOL_NAMES = [
  'search_legislation',
  'lookup_citation',
  'answer_tax_question',
  'extract_contract',
  'read_nfse',
  'lookup_cnpj',
  'start_contract_review',
  'get_contract_review',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** What a caller may do. A tool needs its scope; uploading needs `documents:upload`. */
export const SCOPES = [
  'legislation:read',
  'answer',
  'extract',
  'documents:upload',
] as const;
export type Scope = (typeof SCOPES)[number];

export const TOOL_SCOPES: Record<ToolName, Scope> = {
  search_legislation: 'legislation:read',
  lookup_citation: 'legislation:read',
  answer_tax_question: 'answer',
  extract_contract: 'extract',
  read_nfse: 'extract',
  lookup_cnpj: 'legislation:read',
  start_contract_review: 'extract',
  get_contract_review: 'extract',
};

/**
 * Scopes of a caller without an API key: the same as the public web demo
 * (legislation, answers, public contracts), within the rate limit. Documents
 * of one's own need a key with `documents:upload`.
 */
export const ANONYMOUS_SCOPES: readonly Scope[] = [
  'legislation:read',
  'answer',
  'extract',
];

const NORMS =
  'the CTN (Código Tributário Nacional), LC 214/2025 and LC 227/2026 (the tax reform: IBS, CBS and the Imposto Seletivo), text in force only';

export const toolInputs = {
  search_legislation: z.object({
    query: z
      .string()
      .min(3)
      .max(500)
      .describe(
        'What to look for, in Portuguese, in the words of the law when possible: "prazo de decadência do crédito tributário", "alíquota zero do IBS para cesta básica"',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(10)
      .default(5)
      .describe('How many provisions to return'),
  }),
  lookup_citation: z.object({
    citation: z
      .string()
      .min(3)
      .max(300)
      .describe(
        'A citation with the law: "art. 173 do CTN", "art. 11, § 9º, da LC 214/2025", "arts. 26 e 27 da LC 214"',
      ),
  }),
  answer_tax_question: z.object({
    question: z
      .string()
      .min(5)
      .max(2000)
      .describe('The tax question, in Portuguese, as the user asked it'),
  }),
  extract_contract: z.object({
    documentId: z
      .string()
      .uuid()
      .optional()
      .describe('Id of a contract PDF the user uploaded (POST /documents)'),
    pncpId: z
      .string()
      .optional()
      .describe(
        'Control number of a public contract on PNCP: "49942422000175-2-000467/2026"',
      ),
  }),
  read_nfse: z.object({
    documentId: z
      .string()
      .uuid()
      .describe('Id of an NFS-e XML the user uploaded (POST /documents)'),
  }),
  lookup_cnpj: z.object({
    cnpj: z
      .string()
      .min(14)
      .max(18)
      .describe(
        'The CNPJ, with or without punctuation; letters allowed (alphanumeric CNPJ)',
      ),
  }),
  start_contract_review: z.object({
    documentId: z
      .string()
      .uuid()
      .optional()
      .describe('Id of a contract PDF the user uploaded (POST /documents)'),
    pncpId: z
      .string()
      .optional()
      .describe(
        'Control number of a public contract on PNCP: "49942422000175-2-000467/2026"',
      ),
  }),
  get_contract_review: z.object({
    reviewId: z
      .string()
      .uuid()
      .describe('Id that start_contract_review returned'),
  }),
} satisfies Record<ToolName, z.ZodType>;

export type ToolInput<N extends ToolName> = z.infer<(typeof toolInputs)[N]>;

export const toolTitles: Record<ToolName, string> = {
  search_legislation: 'Search tax legislation',
  lookup_citation: 'Look up a citation',
  answer_tax_question: 'Answer a tax question with citations',
  extract_contract: 'Extract a service contract',
  read_nfse: 'Read and check an NFS-e',
  lookup_cnpj: 'Look up a CNPJ',
  start_contract_review: 'Start a tax review of a contract',
  get_contract_review: 'Read a contract review',
};

export const toolDescriptions: Record<ToolName, string> = {
  search_legislation: `Finds the provisions of Brazilian tax law that deal with a topic, in ${NORMS}. Returns each provision's citation and text, best first. Use it to find where the law deals with something, or to read the sources yourself before answering. Do not use it when the user cites a provision (use lookup_citation) or wants a ready answer with citations (use answer_tax_question).`,
  lookup_citation: `Looks up a citation and reads the provisions it names, in ${NORMS}: the whole article, and whether the cited provision is in force, revoked, vetoed, not found, or ambiguous because the citation has no law and several laws have that article. Use it when the user names an article. Do not use it to search by topic (use search_legislation).`,
  answer_tax_question: `Answers a question on Brazilian tax law from ${NORMS} only, citing the provision behind each claim, or refuses when those texts do not answer it. The answer is a draft for review, not legal advice. Use it when the user wants an answer. Do not use it for questions outside those laws (state or municipal taxes, case law, regulations): it will refuse. Costs a model call.`,
  extract_contract: `Reads a service contract into fields: parties with CNPJ or CPF and role, subject, places of service, total and monthly value, dates, term, withheld taxes with rates, and tax clauses. Give exactly one of documentId (a PDF the user uploaded) or pncpId (a public contract on PNCP). Scanned pages are read by OCR. Fields that fail a check come back in warnings: review those first. Use it for contracts, not for invoices (use read_nfse). Takes up to a minute and costs a model call.`,
  read_nfse: `Reads a service invoice (NFS-e, national standard) from its XML, without a model: provider and client, service code, values, ISS, withheld taxes (INSS, IRRF, CSLL, PIS, COFINS, ISS), net value, IBS and CBS. Also checks it by arithmetic (access key and check digit, CNPJ and CPF, ISS, withholdings, net value, IBS and CBS) and lists what does not add up. Use it for invoices uploaded as XML; a PDF (DANFSe) is not read. Do not use it for contracts (use extract_contract).`,
  lookup_cnpj: `Looks up a company by CNPJ in the public registry of the Receita Federal: legal and trade name, registration status, main activity (CNAE), legal nature, municipality and UF, start date, and whether it opted for Simples Nacional or MEI. Use it to check a company named in a contract or invoice. It does not return partners or contacts. Do not use it to read a contract or an invoice.`,
  start_contract_review: `Starts a tax review of a service contract: reads it, finds its tax points (withheld taxes, tax clauses, place of service) and answers each from ${NORMS}, cited, or refused when those texts do not cover it. Give exactly one of documentId (a PDF the user uploaded) or pncpId (a public contract on PNCP). It runs in the background for a minute or two and returns the review id: read the draft with get_contract_review. The draft then waits for a person to approve, edit or discard each point in TaxCite; no tool can do that. Use it when the user wants a contract reviewed for taxes; to only read the contract's fields, use extract_contract. Costs several model calls.`,
  get_contract_review: `Reads a contract review started with start_contract_review: its stage (reading, planning, answering, awaiting_review, finishing, done, expired, failed), the points of the draft with their answers and sources, and, once a person has reviewed it, the final report. It cannot approve or change the draft: a person does that in TaxCite.`,
};
