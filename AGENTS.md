# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent claude`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

`NodeAdapter` from `@nestjs/platform-node` is the fastest HTTP adapter, ahead of Fastify (https://docs.nestjs.com/http/performance.md).

A route handler can return a web `Response`, a `ReadableStream` or an async generator, and Nest streams it as it's produced (https://docs.nestjs.com/http/streaming-responses.md).

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

In this project, `src/main.ts` creates the app and listens on `PORT` (3000 by default), `src/app.module.ts` is the root module that imports the others, and `AppController` and `AppService` are samples. Unit tests sit beside the code as `*.spec.ts` and the e2e test is in `test/`; Vitest runs them (`npm test`, `npm run test:e2e`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.

## TaxCite

AI assistant for tax law: answers questions citing the legal provision and refuses when there is no evidence. Main language: TypeScript. Models go through the AI SDK (`ai`) with `@ai-sdk/openai-compatible`: OpenRouter (`https://openrouter.ai/api/v1`) when `OPENROUTER_API_KEY` is in `.env` (never commit it), otherwise local Ollama (`http://localhost:11434/v1`, `qwen3:8b`). Models are fixed in `src/llm/models.ts`.

- All LLM access goes through `LlmGateway` (`src/llm/`), which logs every call to `logs/llm-calls.jsonl`.
- Structured output: `LlmGateway.generateStructured` with a Zod schema and retry (example in `src/llm/contract-clause.ts`). It accepts `reasoning` and `routing` per call; errors are in `src/llm/errors.ts`.
- `deepseek-v4-flash` is routed only to DeepInfra and CoreWeave (Wafer does not receive the schema in the prompt and fails extraction).
- Environment variables go through `@nestjs/config`.
- Evals: `npm run eval:extraction` (promptfoo, `evals/`; 30 cases with ground truth in `evals/extraction/cases.json`, scorer in `src/llm/extraction-score.ts`) and `npm run eval:structured`. Change one thing at a time and compare.
- Corpus: official legislation in `data/raw/`, described by `data/sources.json` and `data/NOTES.md`. Do not edit the raw files; check them with `node scripts/verify-sources.mjs`.
- Database: PostgreSQL 17 + pgvector in Docker (`docker-compose.yml`, `npm run db:up`), Drizzle via `@nestjs/drizzle` (`DbModule`, `src/db/schema.ts`). Migrations are generated with `npm run db:generate` and committed in `drizzle/`; the first one (extensions, `pt_unaccent` text search config) is hand-written and must stay first. Column names are explicit snake_case. `src/db/schema.spec.ts` applies the migrations to PGlite. Embeddings: `baai/bge-m3`, 1024 dimensions (`EMBEDDING_DIMENSIONS`).
- Ingestion: `src/ingestion/` parses the raw HTML into provisions (`source-text.ts` reads paragraphs and keeps struck-through text apart, `legal-structure.ts` builds the hierarchy from the labels) and `npm run ingest` loads them with `ingest-norms.ts`. Only text in force is stored; do not index struck-through wording. `chunking.ts` builds the chunks in the same run (short article = one chunk; longer = one per provision with the text above it; only text in force; header with norm and divisions), and embeddings are a separate step: `npm run embed` (`src/embeddings/`) fills only the chunks still empty, in batches, through OpenRouter; `embed-chunks.spec.ts` uses a fake HTTP server, so tests never call the real API and never need a key. Retrieval: `RetrievalService` (`src/retrieval/`) is the single entry point for finding sources (default `rerank`: provisions the question cites, read by regex in `citations.ts` and looked up in `citation-lookup.ts`, then the top 40 semantic candidates reordered by the reranker, with `routed` as fallback if it fails; also semantic, and keyword FTS and hybrid RRF, which run only with `keyword: true` (`npm run search`, never in answers), and `rerank` (cross-encoder, `reranker.ts`, tests use a fake HTTP server); semantic search fetches only the rerank pool (`DEFAULT_RERANK_CANDIDATES`). Keep `npm run eval:retrieval` to the default and the steps it builds on; settings that lost are recorded in README "Design decisions", not rerun every time; `searchAll` runs them all with one embedding call). A new citation format needs a case in `citations.spec.ts`; put new retrieval steps (keyword search, reranking) inside it, not in scripts. `npm run search` is only a thin CLI over it. Retrieval eval: `evals/retrieval/questions.json` (answer key by provision, descendants count) and `npm run eval:retrieval`; when adding questions, read the provision text before writing its key, prefer the paragraph or item that holds the answer, name a nearby trap in `notes`, put a caput that holds part of the answer in `acceptable`, and keep `retrieval-eval.spec.ts` green (it rejects keys not in force, `acceptable` included). `ingest-norms.spec.ts` checks the real files (CTN 1-218, LC 214 1-544, LC 227 1-182); if a source changes, read the parser warnings before trusting the counts.
- Answers: `AnswerService` (`src/answer/`) is the only way to produce an answer; keep the deterministic rules (clarify on ambiguous citations, report revoked ones, refuse with no sources) before the model and the source-id check after it. Never let an answer through without a valid source, and keep only declared provisions that exist in a source used (`checkProvisions`, against the source's `provisionKeys`). The model reads whole articles by default (`ANSWER_CONTEXT=article`, `article-expansion.ts`; `chunk` gives it the raw chunks); an article given in part lists its parts in `covers`, which `hitMatches` uses for scoring. Faithfulness: `npm run eval:faithfulness` (promptfoo, judge in `faithfulness.ts`) reads the answer-eval logs; keep the judge on another model family than the answer model. Answer eval: `npm run eval:answer` (positives = the retrieval questions; negatives in `evals/answer/negatives.json`, checked by `answer-eval.spec.ts`).
- Privacy: send only public legislation and sample or anonymized contracts to external providers, never real client documents.
- Observability is planned (Langfuse). No third-party telemetry is enabled.
