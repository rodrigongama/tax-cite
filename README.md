# TaxCite

AI assistant for tax law. It is designed to answer questions **citing the legal provision** and to refuse when there is not enough evidence, and to draft preliminary opinions with sources for human review. Backend in NestJS (TypeScript).

## Status

| Area                                                                                   | State   |
| -------------------------------------------------------------------------------------- | ------- |
| LLM gateway (multi-provider, validated structured output, cost and latency logging)    | Done    |
| Extraction eval (30 labelled cases, promptfoo)                                         | Done    |
| Legislation corpus (CTN, LC 214/2025, LC 227/2026): download, parser and database load | Done    |
| Chunking (4,365 chunks, no embeddings yet)                                             | Done    |
| RAG with cited answers and refusal                                                     | Planned |

## Requirements

- Node 24 (there is an `.nvmrc`; with nvm: `nvm use`)
- npm
- Docker (PostgreSQL with pgvector runs in a container)
- Optional: [Ollama](https://ollama.com) with a downloaded model, to run without cost or API keys (`ollama pull qwen3:8b`)

## Getting started

```bash
npm install
npm run db:up        # PostgreSQL + pgvector in Docker
npm run db:migrate   # applies the migrations in drizzle/
npm run ingest       # parses data/raw and loads the legislation into the database
npm run embed        # fills the chunk embeddings (needs OPENROUTER_API_KEY in .env)
npm run answer -- "your question"   # cited answer or refusal
npm run search -- "your question"   # top 5 chunks (cited + reranked semantic)
npm run start:dev    # http://localhost:3000
```

| Command                     | Description                                                          |
| --------------------------- | -------------------------------------------------------------------- |
| `npm run start:dev`         | Starts the API in watch mode                                         |
| `npm run build`             | Compiles to `dist/`                                                  |
| `npm test`                  | Unit tests (Vitest)                                                  |
| `npm run test:e2e`          | End-to-end test                                                      |
| `npm run lint`              | Lint (oxlint)                                                        |
| `npm run eval:structured`   | Measures which models return valid structured output                 |
| `npm run eval:extraction`   | Contract extraction eval (30 cases, promptfoo)                       |
| `npm run ingest`            | Loads the legislation in `data/raw` into PostgreSQL                  |
| `npm run embed`             | Embeds the chunks that have no vector yet (`--limit N` to try a few) |
| `npm run search -- \"...\"` | Prints the closest chunks to a question (semantic search)            |

The port can be changed with the `PORT` variable. Variables from `.env` (such as `OPENROUTER_API_KEY`) are loaded by `@nestjs/config`; `.env` is never committed.

## Web UI

`web/` is a separate Vite + React + TypeScript + Tailwind project (a static site; it shares nothing with the Nest build). One screen: ask a question, read the answer with its `[S1]` markers, and click a marker to read the text of the provision the model was given. The sources appear as soon as they are read and the text is written as it streams. It also shows refusals, clarifying questions (pick the norm) and the review note.

```bash
cd web && npm install
npm run dev     # http://localhost:5173, proxies /answer to localhost:3000 (run `npm run start:dev` in the root)
npm test        # parser for the [S1] markers
npm run build   # type-checks and writes web/dist
```

For a deployed UI set `VITE_API_URL` at build time (see `web/.env.example`) and add the UI's address to `CORS_ORIGIN` on the API.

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

## Database

PostgreSQL 17 with pgvector, run locally with `docker-compose.yml`. The default connection string matches the compose file; set `DATABASE_URL` in `.env` to use another database. Schema in `src/db/schema.ts` (Drizzle), migrations in `drizzle/`.

| Table               | Holds                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `norm`              | A legal document: name, source URL, download date and SHA-256                                                                                             |
| `provision`         | A unit of a norm (article, paragraph, item), with its parent, stable key and citation                                                                     |
| `provision_version` | One wording of a provision, with status (`vigente`, `revogado`, `vetado`, `substituido`) and the amending norm. At most one current wording per provision |
| `chunk_set`         | One indexing run: chunking strategy and embedding model, so strategies can be compared                                                                    |
| `chunk`             | What retrieval searches: text with context header, `vector(1024)` embedding with an HNSW index, and a Portuguese `tsvector` with a GIN index              |

The first migration creates the `vector` and `unaccent` extensions and a text search configuration, `pt_unaccent` (Portuguese stemming, accent-insensitive). `src/db/schema.spec.ts` applies the real migrations to an in-process PostgreSQL (PGlite) and checks the constraints, the text search and the vector ordering.

## Ingestion

`npm run ingest` reads the three files in `data/raw`, checks their SHA-256 against `data/sources.json`, parses them (`src/ingestion/`) and replaces the stored norms in one transaction. It is safe to run again; the chunks of a replaced norm are deleted with it.

- The official HTML has no semantic structure, so the parser reads the label at the start of each paragraph (`Art. 5º`, `§ 2º`, `III -`, `a)`) to rebuild the hierarchy: article, paragraph, item, sub-item. `key` comes from that hierarchy (`art11§9-III-a`) and means the same in every norm.
- Compiled texts keep the old wording struck through next to the new one. Only the text in force is stored. An article that was revoked whole keeps its row, with no text and status `revogado`.
- The source's notes (`(Redação dada pela Lei Complementar nº 227, de 2026)`, `(Revogado ...)`, `(VETADO)`) become `marker` and `status`, and `amended_by_norm_id` when the note names a norm in the corpus.
- Wording that an amending law quotes for another norm is skipped. Tables and annexes are not stored.
- The same run builds the chunks (`src/ingestion/chunking.ts`, chunk set `provision-with-context-v1`): an article of up to 1,500 characters is one chunk with its paragraphs and items; a longer one is split by provision, each chunk starting with the text above it (caput, item). Every chunk begins with the norm and its divisions (`LC 214/2025 | LIVRO I - ... | CAPÍTULO II - ...`). Revoked and vetoed provisions have no chunk. The embeddings (`baai/bge-m3`) are filled in a later step, so `chunk.embedding` is empty after `npm run ingest`; the `tsvector` is generated by the database.
- `npm run embed` (`src/embeddings/`) sends the chunk texts, which are public legislation, to OpenRouter in batches of 32 and stores the `baai/bge-m3` vectors. It only fills chunks that are still empty, so an interrupted run continues where it stopped, and it refuses a model other than the one the chunk set was built for. Rate limits and server errors are retried; a wrong vector size is an error. Tested against a fake embeddings server. Running `npm run ingest` again recreates the chunks, so the vectors have to be generated again.
- Retrieval (`src/retrieval/`) has three methods: semantic (cosine distance on the HNSW index), keyword (PostgreSQL full-text search on `chunk.tsv`, Portuguese stemming, accents ignored, the question's words joined with OR and ranked by `ts_rank_cd`) and hybrid (both lists, 50 candidates each, fused with Reciprocal Rank Fusion, k = 60). The keyword search is not BM25: Postgres has no IDF, so common legal words weigh as much as rare ones. `npm run search -- "question"` prints the top chunks (`rerank` by default; `--method routed|semantic|keyword|hybrid`). In the first comparison (25 questions) hybrid scored below semantic alone: recall@5 0.52 (0.64 with the semantic list weighted 2:1) against 0.80, because the keyword list adds no question the semantic search misses and RRF pushes semantic-only top hits down. Semantic search is the base of the default method until a change beats it in the eval. The logic lives in `RetrievalService` (`src/retrieval/`), which the CLI, the retrieval eval and the future answer endpoint share; keyword search and reranking will go in there too.
- Reranking (`reranker.ts`), the default method (`rerank`): cited provisions first, then the top 40 semantic candidates reordered by a cross-encoder through OpenRouter's `/rerank` endpoint (`RERANK_MODEL`, default `cohere/rerank-5-fast`). If the reranker fails, retrieval falls back to `routed` (cited + semantic). On 118 questions it reached recall@5 0.95 and MRR 0.82, against 0.87 / 0.76 for `routed`; adding 20 keyword candidates to the pool lowered recall (0.93), so keyword search stays out of the default. Semantic search fetches exactly the rerank pool (`DEFAULT_RERANK_CANDIDATES`, 40). Keyword search and the hybrid fusion do not run when answering; `npm run search --method keyword|hybrid` still runs them by hand.
- `npm run eval:retrieval` runs the 100 questions in `evals/retrieval/questions.json` (25 each of legal wording, plain language, exact terms such as article numbers and acronyms, and questions that cite a provision; 55 on LC 214/2025, 30 on the CTN, 15 on LC 227/2026; 70 with every key at paragraph or item level, and each naming a nearby provision that looks right but does not answer) through `RetrievalService` and reports recall@5 and MRR for rerank (the default) and the two steps it builds on, routed (cited + semantic) and semantic, overall and per style, plus the latency of each stage and what the answer model would read (6 chunks or up to 6 articles); details go to `logs/`. It is meant to run after every retrieval change. Methods and settings that lost (keyword, hybrid, other rerank pools) were measured once and are recorded under "Design decisions" instead of running every time. The answer key points to provisions (`"LC 214/2025:art11-X"`), not chunks: any part of the expected provision counts, so the same key works for any chunking strategy. A test checks that every key exists in force in the parsed texts.
- Result, checked against the real files in `src/ingestion/ingest-norms.spec.ts`: CTN arts. 1 to 218, LC 214 arts. 1 to 544 and LC 227 arts. 1 to 182, with no gaps.

## Answers

`AnswerService` (`src/answer/`, also `POST /answer` with `{ "question": "..." }` and `npm run answer -- "question"`) turns a question into a cited answer, a refusal or a clarifying question:

1. Retrieval (`RetrievalService.retrieve`) returns the chunks and the status of each provision the question cites. By default (`ANSWER_CONTEXT=article`, "small to big") it takes the 10 best chunks and the model reads the articles they came from, at most 6: chunks of the same article become one source, an article of up to 10,000 characters (999 of the corpus's 1,000) is given whole, and a longer one (only LC 227 art. 113) is given as its caput plus the paragraphs and items the chunks came from, with `[…]` where text was left out (`src/retrieval/article-expansion.ts`). Search still matches small chunks; only what the model reads grows. On 133 cases this cut false refusals from 7 to 2 and raised citation accuracy from 0.88 to 0.93 against the 6 best chunks (`ANSWER_CONTEXT=chunk`), for 28% more input tokens. The limit was 6,000 at first; nine articles then went in part, and in the questions about LC 214 art. 11 and art. 26 the item that held the answer was left out, so the model refused or answered from the wrong paragraph.
2. Decided without the model: an article cited without its law that exists in more than one norm gets a clarifying question (`clarify`); a cited provision that is revoked or vetoed, with nothing else retrieved, is reported as such with the source's note; a citation that does not exist, or no sources at all, is refused.
3. The model (`ANSWER_MODEL`, default `deepseek-v4-flash`) gets the sources numbered `[S1]`, `[S2]`... and must answer only from them, cite each claim, list the provisions that hold the answer, at most 3 ("LC 214/2025, art. 26, IV"; asking for every provision it mentions raised output tokens by about 37%) and return `refused` when they do not answer. It must not conclude that an exception does not exist because the sources leave it out: when they hold only the general rule and not the case asked, it refuses; when a source itself limits or forbids ("somente", "é vedado"), that is the answer. Replaying the exact sources of four logged answers 3 times each, this rule turned 5 wrong answers in 6 into refusals where the provision that held the answer was missing (q059, q073) and kept the 6 right ones where the source limits or forbids (q037, q063); on 3 full runs it changed no status (the same 4 false refusals, no wrong answer) and the median model time went from about 3.9 s to 4.8 s, as the model reasons a little more. Output is validated with Zod (`answer-schema.ts`).
4. Checked after the model: source ids that do not exist are dropped and reported; an answer left without any valid source becomes a refusal. Declared provisions are read with the citation regex (a note in parentheses, such as "revogado pela LC 227/2026", is ignored, or its law would be taken for the norm) and kept only if they exist in an article among the sources used (`provisions`; a whole or partial article carries the keys of its provisions, so a paragraph or item that does not exist is dropped, though a real one cited by mistake is not); the rest are reported (`invalidProvisions`). Every answer comes with a note that it is a preliminary draft for review.

`POST /answer/stream` sends the same answer as server-sent events, for the UI: `sources` as soon as retrieval ends (everything the model will read, ~1.8 s), `delta` with the text as the model writes it, `reset` if it has to try again, then `result` (what `POST /answer` returns, after the same checks, so it can drop sources or turn the answer into a refusal; the UI replaces the text it showed) or `error`. It is a POST so questions stay out of URLs and logs, and closing the connection cancels the model call. The model reasons before it writes, so the text starts later than the sources; `usage.firstTextMs` in the result records how much later. `POST /answer` and the evals do not use streaming.

The public API is limited to protect the OpenRouter key: `POST /answer` is rate limited per IP (`@nestjs/throttler`, 10 requests per 60 seconds by default; `THROTTLE_LIMIT` and `THROTTLE_WINDOW_SECONDS` change it; over the limit it answers 429 with `Retry-After`), and browsers may call it only from the origins in `CORS_ORIGIN` (unset: no CORS headers). Behind a proxy set `TRUST_PROXY=1`, or every client shares the proxy's IP and the limit.

`npm run eval:answer` runs the full pipeline (retrieval + model) on the 100 retrieval questions, which should all be answered, and on 15 negatives in `evals/answer/negatives.json` (outside the corpus or citing a provision that does not exist: refuse; citing a revoked provision: say so; an article in more than one law: ask which). It scores the status, whether the answer cites an expected provision (for questions that name two provisions, citing all of them is reported as `allCited` but is not a failure: a correct answer often cites only the one that holds the rule), whether the provision it names is the expected one (`provision`: the exact provision or a part of it, not only its article; `neighbor` counts answers that name another paragraph or item of the expected article, which a source-level check cannot see once sources are whole articles; logs without declared provisions are read from the answer text), the precision of the named provisions (`precision`: the share of them that are in the key, averaged over answers whose key is below the article, with the count beside it; each answer below 1 is listed, since off the key can be a mistake or a key to extend), how many answers name the trap their question was written around (`trap`: the nearby provision that looks right but does not answer, 98 questions; on the baseline runs 3 to 7 of 94 answers named it, almost always next to the right provision), false refusals, invented source ids, cost and latency (`--models a,b` to compare models, `--context chunk,article` to compare what the model reads, `--limit N` to try a few, `--ids q14,q18` for chosen questions). Each run is saved in `logs/` with the answers and the source texts, so faithfulness (is every sentence backed by its sources?) can be judged later without generating the answers again.

`npm run eval:faithfulness` does that judging, in promptfoo (`evals/faithfulness.yaml`): a judge model from another family (`claude-sonnet-5.5`; on the first 10 answers it agreed with `gpt-5.6-luna` on 9 and was right on the tenth, where luna accepted the premises of an answer and rejected its conclusion; about US$ 1 for a full log) splits each answer of the newest answer-eval log (or `FAITHFULNESS_LOG=...`) into claims about the law and marks each one supported, unsupported or contradicted by the texts of the sources the answer cites, using only those texts (`src/answer/faithfulness.ts`). The score is the share of supported claims; an answer fails on any other. It does not check whether the answer is complete or whether retrieval found the right provision. The judge is a model too, so its verdicts are checked by hand on a sample before the score is trusted.

`docs/architecture.md` diagrams the whole path, from downloading a law to the answer, and the database tables (`docs/architecture.svg` is the same flow as a picture). `docs/tables.md` walks through the tables with real rows. `docs/question-flow.md` follows one question through every step of `AnswerService`, with real data.

## Design decisions

- **One gateway for all model calls**, so cost, latency and failures are recorded in one place and providers can be swapped without touching callers.
- **Provider routing for `deepseek-v4-flash`:** only DeepInfra and CoreWeave, in that order, requiring support for the parameters sent (`DEEPSEEK_ROUTING`). Wafer is excluded: in the extraction eval it did not receive the schema in the prompt and passed 2 of 20 cases (DeepInfra: 20 of 20).
- **Embedding model:** `baai/bge-m3` through OpenRouter (1024 dimensions, 8.2K-token context, US$ 0.01 per million tokens). It is multilingual, so it covers Portuguese legal text, and its weights are open, so it can also run locally. `qwen/qwen3-embedding-8b` and `openai/text-embedding-3-small` are the first candidates to compare in the retrieval eval; a model with a different native size needs its own column or an adjustable output size.
- **Cited provisions are looked up, not searched.** When a question cites a provision ("art. 173 do CTN", "art. 11, § 9º, da LC 214"), a regex reads the citation and the provision is fetched by its key and put first; semantic search still runs and fills the rest (`routed`, the default method). Why a regex and not an LLM to classify the question:
  - It is free, deterministic and testable: there is a unit test per citation format.
  - It cannot make any question worse. A question that cites nothing gets no lookup and exactly the semantic result. That is the difference from RRF, which reordered everything and lowered the legal-wording questions; the lookup only adds.
  - An LLM would only make sense if the regex failed often, for example "the article about decadência" with no number, and semantic search already handles that case.
- **An article cited without its law** ("art. 173" exists in all three norms) is looked up in every norm, and the one whose text is closest to the question wins. An LLM is not asked to answer first: TaxCite answers from sources, and the law changed after many models were trained. When the question is only the citation, or two norms tie, retrieval returns the candidates marked `ambiguous` and the answer layer decides (asking the user is the plan). A revoked provision is returned with its status and note so the answer can say it was revoked; a citation that does not exist comes back `not_found`, a signal for refusal.
- **No keyword search and no hybrid fusion.** Postgres full-text search on `chunk.tsv` (Portuguese stems, accents ignored) scored recall@5 0.42 on the earlier 118-question set, against 0.80 for semantic search; 0.06 on plain-language questions, which rarely use the law's words. Reciprocal Rank Fusion of both lists scored 0.69 (0.75 with the semantic list weighted 2:1): the keyword list added almost no question that semantic search missed, and fusion pushed good semantic hits down. Giving the reranker 20 semantic + 20 keyword candidates instead of 40 semantic ones scored 0.93 against 0.95 (last measured on day 15). Questions that cite a provision, where exact words matter most, are served by the citation lookup instead. Code and the `tsv` index stay for `npm run search` and for a future corpus where the trade-off may differ.
- **Rerank pool of 40 semantic candidates.** On the earlier 118-question set (day 15): 20 candidates → recall@5 0.93, MRR 0.81, rerank 580 ms (p50), about 15K characters sent; 40 → 0.95, 0.82, 703 ms, 30K; 60 → 0.93, 0.82, 739 ms, 45K. With 20, four plain-language questions whose answer semantic search ranked 21st–40th were lost (q03, q16, q71, q75); with 60, the extra candidates were distractors the reranker put above the answer (q72, q108).
- **The answer model reasons at the provider's default.** Replaying the sources of four logged answers with the final prompt, 3 runs each (q059 and q073 must be refused, q037 and q063 answered): `none` spends no reasoning tokens but let wrong answers through (q059 refused in 1 of 3 runs, q073 in 2 of 3); `low` and `minimal` got all 12 right, like the default, and spent 20.7K and 21.9K reasoning tokens over the 24 calls against 24.8K at the default, 16% and 12% less, which one run cannot tell from noise. Lower effort also pushes the model toward refusing: with the old prompt, q073 was answered in 3 of 3 runs at the default but refused in 2 of 3 at `low` and 3 of 3 at `minimal`. Whether that makes it refuse questions it should answer needs the full eval (3 runs of 100 questions), which was not run because the saving is small. The option used to set the level was removed after the test; `reasoning` is still a gateway option (`StructuredOptions`).
- **Versioned wordings:** an amendment adds a `provision_version` instead of overwriting text, so revoked and superseded wordings stay out of retrieval by default but remain traceable.
- **Privacy:** only public legislation and sample or anonymized contracts are sent to third-party providers. The OpenRouter key lives only in `.env`.

## Roadmap

1. RAG over legislation: pgvector, hybrid search, reranking, answers citing the provision, refusal without evidence
2. Structured contract extraction
3. MCP server
4. Analysis agent with human approval
5. Evals, security and observability (Langfuse)
6. Production deployment
