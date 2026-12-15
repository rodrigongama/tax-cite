# TaxCite

AI assistant for tax law. It is designed to answer questions **citing the legal provision** and to refuse when there is not enough evidence, and to draft preliminary opinions with sources for human review. Backend in NestJS (TypeScript).

## Status

| Area                                                                                | State                             |
| ----------------------------------------------------------------------------------- | --------------------------------- |
| LLM gateway (multi-provider, validated structured output, cost and latency logging) | Done                              |
| Extraction eval (30 labelled cases, promptfoo)                                      | Done                              |
| Legislation corpus (CTN, LC 214/2025, LC 227/2026)                                  | Downloaded, ingestion in progress |
| RAG with cited answers and refusal                                                  | Planned                           |

## Requirements

- Node 24 (there is an `.nvmrc`; with nvm: `nvm use`)
- npm
- Optional: [Ollama](https://ollama.com) with a downloaded model, to run without cost or API keys (`ollama pull qwen3:8b`)

## Getting started

```bash
npm install
npm run start:dev   # http://localhost:3000
```

| Command                   | Description                                          |
| ------------------------- | ---------------------------------------------------- |
| `npm run start:dev`       | Starts the API in watch mode                         |
| `npm run build`           | Compiles to `dist/`                                  |
| `npm test`                | Unit tests (Vitest)                                  |
| `npm run test:e2e`        | End-to-end test                                      |
| `npm run lint`            | Lint (oxlint)                                        |
| `npm run eval:structured` | Measures which models return valid structured output |
| `npm run eval:extraction` | Contract extraction eval (30 cases, promptfoo)       |

The port can be changed with the `PORT` variable. Variables from `.env` (such as `OPENROUTER_API_KEY`) are loaded by `@nestjs/config`; `.env` is never committed.

## LLM gateway

A single layer between the app and the model providers (`src/llm/`). The rest of the project calls the gateway, never a provider directly.

- `LlmGateway.generate(model, prompt)` returns `{ text, record }`.
- `LlmGateway.compare(prompt)` calls every configured model with the same prompt; one failure does not affect the others.
- `LlmGateway.generateStructured(model, prompt, schema)` asks for an object that matches a Zod schema and returns `{ data, attempts, record }`. If the response does not validate, it retries (up to 3 attempts), sending the previous answer and the error back to the model. A truncated (`length`) or blocked (`content-filter`) response is not retried and becomes a `StructuredOutputError` with `reason` `truncated` or `refused`; when attempts run out, `invalid`. Network errors and timeouts propagate. Options: `maxAttempts`, `reasoning` (reasoning level, sent as `reasoning_effort`) and `routing` (OpenRouter provider routing for that call only). Errors live in `src/llm/errors.ts`; `errorMessage` includes the status and body when a provider fails (for example a 429).
- Example schema: `src/llm/contract-clause.ts` (parties, subject, monthly value, dates and withheld taxes of a contract; missing fields are `null`).
- Every call is appended to `logs/llm-calls.jsonl` (or `LLM_LOG_FILE`): `timestamp`, `model`, `status`, `ms`, `promptChars`, `inputTokens`, `outputTokens`, `reasoningTokens`, `cost`, `error`, `provider` (who served it on OpenRouter) and, for structured output, `attempt` and `reasoning`. The prompt text is not stored, only its length. If writing the log fails, the response is still returned.
- Each call has a 60-second timeout.
- Cost: the value reported by the provider (OpenRouter returns `cost`); otherwise the `PRICES` table in `src/llm/models.ts`; otherwise zero.
- Models are defined in `src/llm/models.ts`. With `OPENROUTER_API_KEY` set: `deepseek-v4-flash` (paid, very cheap), `gemma-4-31b` and `nemotron-3-ultra` (free, subject to shared rate limits). Without the key, only `qwen3-8b-local` (`qwen3:8b` on a running local Ollama).

```bash
npm run start:dev
curl localhost:3000/llm/models
curl -X POST localhost:3000/llm/compare -H 'content-type: application/json' \
  -d '{"prompt":"Explain in one sentence what a token is in an LLM."}'
curl -X POST localhost:3000/llm/generate -H 'content-type: application/json' \
  -d '{"model":"gemma-4-31b","prompt":"Hello"}'
```

API errors: `400` for an invalid request or unknown model, `502` when the provider fails.

## Evals

`evals/extraction/cases.json` holds 30 sample contracts (never real ones) with hand-written ground truth, including cases where the correct answer is `null` and 10 hard cases. `src/llm/extraction-score.ts` compares the output with the ground truth field by field (parties, roles, monthly value, dates and taxes; the contract subject is not scored). promptfoo runs the cases against DeepInfra only, with no fallback (`evals/promptfooconfig.yaml`).

```bash
npm run eval:extraction
npx promptfoo@latest view   # results at http://localhost:15500
```

The `file://` paths in the YAML are relative to `evals/`. The provider (`evals/extraction/provider.mjs`) uses the code compiled to `dist/`, so the script builds first.

`npm run eval:structured [-- runs [model]]` runs the same extraction (on a sample contract, never a real one) several times per model and counts valid outputs and first-attempt successes. It is used to find which free models support structured output.

## Data

`data/` holds the official legislation used as the corpus, as downloaded from planalto.gov.br: the National Tax Code (Lei 5.172/1966), LC 214/2025 (IBS, CBS and IS) and LC 227/2026. `data/sources.json` records the URL, download date and SHA-256 of each file, and `data/NOTES.md` describes the quirks of the raw HTML that ingestion has to handle. Verify integrity with `node scripts/verify-sources.mjs`.

## Design decisions

- **One gateway for all model calls**, so cost, latency and failures are recorded in one place and providers can be swapped without touching callers.
- **Provider routing for `deepseek-v4-flash`:** only DeepInfra and CoreWeave, in that order, requiring support for the parameters sent (`DEEPSEEK_ROUTING`). Wafer is excluded: in the extraction eval it did not receive the schema in the prompt and passed 2 of 20 cases (DeepInfra: 20 of 20).
- **Privacy:** only public legislation and sample or anonymized contracts are sent to third-party providers. The OpenRouter key lives only in `.env`.

## Roadmap

1. RAG over legislation: pgvector, hybrid search, reranking, answers citing the provision, refusal without evidence
2. Structured contract extraction
3. MCP server
4. Analysis agent with human approval
5. Evals, security and observability (Langfuse)
6. Production deployment
