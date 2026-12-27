# TaxCite

An assistant for Brazilian tax law that answers **only from the text of the law, citing the provision**, and refuses when the sources do not answer. It reads the National Tax Code (CTN) and the two complementary laws of the tax reform (LC 214/2025 and LC 227/2026). It also reads public service contracts into structured fields (parties, values, dates, withheld taxes, tax clauses), measured field by field on 30 contracts, and checks service invoices (NFS-e) without a model. A contract review puts the two together: it finds a contract's tax points, answers each from the law with its provision, and waits for a person to approve, correct or discard each one before it writes the report. All of it is also offered to other assistants and agents as eight tools over MCP, with API keys, scopes and consent for a client's own documents. Backend in NestJS (TypeScript), UI in React. Every answer is a preliminary draft for human review, not legal advice.

**Live demo:** https://tax-cite.vercel.app/

<!-- 2-minute video: add the link here once it is recorded. -->

## The case

**The problem.** Asked a tax question, a general-purpose model answers with confidence, and often with an article number that does not say what it claims, a wording that was revoked, or a rule without the exception that changes the result. In tax law a neighbouring paragraph, a revoked item or an omitted exception is the difference between a right and a wrong answer, and a reviewer can only trust an answer when each claim points to the provision that backs it.

**The approach.** The model never answers from memory:

1. Retrieval finds the provisions. A regex reads the citations in the question and fetches them by key, semantic search finds the rest, and a reranker orders the candidates.
2. The model reads whole articles, numbered `[S1]`, `[S2]`..., and must cite each claim, list the provisions that hold the answer, or refuse.
3. Rules before the model (revoked, nonexistent or ambiguous citation) and checks after it (invented sources dropped, an answer with no valid source turned into a refusal) decide what reaches the user.
4. Every change was kept or dropped by an eval: 100 hand-written questions that should be answered, plus 15 that must be refused, answered as revoked or sent back with a clarifying question.

**The scope.** Portuguese. Three norms (4,365 chunks), the text in force, with the amendment history kept in the database. No case law, no regulations, no state or municipal tax law.

## Results

The final pipeline, three runs of `npm run eval:answer` (100 questions that should be answered and 15 negatives; answer model `deepseek-v4-flash`):

| Measure                                                                  | Result                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Status right (answered, refused, asked, revoked)                         | 0.965 in every run (111 of 115)                                                   |
| Negatives (outside the corpus, nonexistent or revoked, ambiguous)        | 15 of 15                                                                          |
| Answered where it should have refused                                    | 0                                                                                 |
| False refusals                                                           | 4 of 100, always the same four (q021, q042, q059, q083)                           |
| The answer cites an expected provision                                   | 0.961                                                                             |
| It names the expected provision (the exact one or a part of it)          | 0.939                                                                             |
| Precision of the provisions it names                                     | 0.77 to 0.80                                                                      |
| Answers that name the nearby provision the question was written to trick | 7, 4 and 2 of 94                                                                  |
| Invented source ids                                                      | 0                                                                                 |
| Faithfulness (claims backed by the text of the cited sources)            | 0.92 (90 of 98), measured on the first v5 run, before the prompt rule, by a judge |
| Cost                                                                     | US$ 0.024 to 0.041 per run of 115 questions                                       |
| Time                                                                     | median 6.6 s, p95 14.7 s (mean of the three runs)                                 |

Retrieval alone (`npm run eval:retrieval`, 100 questions, recall@5): the default method reaches 0.93 (MRR 0.82). What it adds over plain semantic search is on the questions in plain language:

| Style (25 questions each)               | Semantic search | Citation lookup + rerank (default) |
| --------------------------------------- | --------------- | ---------------------------------- |
| Legal wording                           | 0.96            | 1.00                               |
| Plain language                          | 0.68            | 0.80                               |
| Exact terms (article numbers, acronyms) | 1.00            | 0.92                               |
| Cites a provision                       | 1.00            | 1.00                               |
| All                                     | 0.91            | 0.93                               |

The set has 100 questions, so one question is 0.01 overall and 0.04 within a style. Differences of one or two questions are inside the run-to-run noise: three runs of the same configuration gave the same status, but different counts of answers naming the trap provision (7, 4 and 2) and medians of 5.9 to 7.5 s.

Time: the sources are known after about 1.3 to 1.5 s (median retrieval), and the rest is the model, which reasons before it writes (about 80% of its output tokens are reasoning). That is why the UI shows the sources first and streams the text.

### Examples

Real outputs from the eval log (the sources are the articles `[S1]` refers to):

> **Q.** Em que prazo se extingue o direito de a Fazenda Pública constituir o crédito tributário e quais são os marcos de início da contagem previstos no CTN?
>
> **A.** O direito de a Fazenda Pública constituir o crédito tributário extingue-se após 5 (cinco) anos, conforme o art. 173 do CTN [S1]. A contagem começa: (I) do primeiro dia do exercício seguinte àquele em que o lançamento poderia ter sido efetuado; ou (II) da data em que se tornar definitiva a decisão que houver anulado, por vício formal, o lançamento anteriormente efetuado [S1]. (...)
>
> Provisions named: CTN, art. 173, I · CTN, art. 173, II · CTN, art. 173, parágrafo único

When the source itself sets the limit, that is the answer (q037): asked whether _dação em pagamento_ is accepted, the model answers that it is, "mas somente em bens imóveis", and names CTN, art. 156, XI. A question about "art. 999 do CTN" is refused without calling the model, because the CTN has no such article. "O que diz o art. 173?" gets a question back, because the article exists in all three norms.

## How it works

```mermaid
flowchart LR
  Q["Question"] --> C["Citation lookup<br/>regex, then fetch by key"]
  Q --> S["Semantic search<br/>bge-m3, top 40"]
  S --> R["Rerank<br/>cohere rerank-5-fast"]
  C --> M["Merge<br/>cited first, top 10 chunks"]
  R --> M
  M --> X["Expand to whole articles<br/>up to 6"]
  X --> G{"Rules before the model"}
  G -- "article in several laws" --> CL["Ask which law"]
  G -- "nothing found, or revoked" --> RF["Refuse, or say it was revoked"]
  G -- "sources found" --> L["LLM with sources S1..S6<br/>structured output"]
  L --> V["Checks after the model<br/>invented ids, provisions"]
  V --> A["Answer, sources, provisions<br/>and the review note"]
```

`docs/architecture.md` draws the whole path, from downloading a law to the answer. `docs/question-flow.md` follows one question through every step with real data, and `docs/tables.md` walks through the database tables.

What made the difference, with the numbers behind each:

- **What the question cites is looked up, not searched.** A regex reads "art. 173 do CTN" and fetches the provision by key. It cannot make a question worse (a question with no citation gets exactly the semantic result), which is what separates it from fusion, which reordered everything.
- **Search small, read big.** Chunks are small so that search is precise, but the model reads the whole article they came from. On 133 cases this cut false refusals from 7 to 2 and raised citation accuracy from 0.88 to 0.93, for 28% more input tokens.
- **The model must be able to say no.** Refusal is a status in the output schema, a rule in the prompt forbids concluding from what the sources leave out, and the checks after the model turn an answer without a valid source into a refusal.
- **The evals decide.** Each retrieval or prompt change is run against the same questions before it stays. The next section lists what lost.

## Experiments that did not make it

Each idea was measured against the eval set before it was kept or dropped. The older rows were measured on an earlier set of 118 or 133 questions, which was replaced by the current 100 (answer key v5).

| Idea                                                    | Measured                                                                                        | Decision                |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------- |
| Keyword search alone (Postgres full text)               | recall@5 0.42 against 0.80 for semantic; 0.06 on plain-language questions                       | Not in the default path |
| Hybrid fusion of keyword and semantic (RRF)             | 0.69 (0.75 with the semantic list weighted 2:1)                                                 | Dropped                 |
| 20 semantic and 20 keyword candidates for the reranker  | 0.93 against 0.95 for 40 semantic                                                               | Dropped                 |
| Rerank pool of 20, 40 or 60 (v4)                        | 0.93, 0.95 and 0.93                                                                             | 40                      |
| The 6 best chunks, or the whole articles they came from | false refusals 7 against 2, citation 0.88 against 0.93, 28% more input tokens                   | Whole articles          |
| Article limit of 6,000 characters                       | nine articles went in part; in LC 214 art. 11 and art. 26 the item with the answer was left out | 10,000                  |
| Ask the model for every provision it mentions           | 37% more output tokens                                                                          | At most 3               |
| Query rewriting                                         | below                                                                                           | Dropped                 |
| Prompt rule against concluding from silence             | below                                                                                           | Kept                    |
| Reasoning level of the answer model                     | see "Design decisions"                                                                          | Provider default        |
| Rerank pool of 20 instead of 40, final pipeline         | below                                                                                           | 40                      |

### Query rewriting (dropped)

The plain-language questions were the weak spot: the user says "não me deu nota fiscal" and the law says "documento fiscal idôneo". A cheap model (`deepseek-v4-flash`, no reasoning) rewrote each question in the law's words, the search ran on both texts and the reranker compared the candidates with both. The provisions a question cites were still read from the original question.

Retrieval improved: what the model reads covered the expected provision in 96 of 100 questions without the rewrite and in 98 with it (plain language, 84% to 92%), and it won q001, q026 and q042 without losing any. The gain depended on the reranker seeing both texts; with the question only it was 0.95, no better than without the rewrite. The rewrite itself cost 1.1 s (median) and under US$ 0.0001 per question. Three runs of the full answer eval each:

| Answer eval                  | Without the rewrite | With the rewrite    |
| ---------------------------- | ------------------- | ------------------- |
| Status right                 | 0.965, 0.965, 0.965 | 0.974, 0.983, 0.983 |
| False refusals               | 4, 4, 4             | 3, 2, 2             |
| Names the expected provision | 0.939 in all three  | 0.909, 0.910, 0.920 |
| Median time                  | 5.4 to 5.7 s        | 7.2 to 7.6 s        |

**Decision: dropped, and the code removed** (the patch stays out of git, in the ignored `logs/`). The gain, about 1.7 answers per run, does not pay for 1.8 s more on every question, and the rewrite introduced wrong answers, which cost more than a refusal in a legal assistant: in q073 it changed the subject ("quanto do que recebo conta para nanoempreendedor" became "base de cálculo do motorista"), art. 26, § 10 left the pool and the answer said the whole ride counts. Its two wrong answers (q059 and q073) shared a cause that exists without the rewrite too: retrieval did not bring the provision that held the exception (art. 66, III and art. 26, § 10) and the model concluded that no exception existed because the sources did not mention one.

### The prompt rule against silence (kept)

Rule 4 of the answer prompt says the sources are excerpts of the law, not the whole law: when they hold only the general rule and not the case asked, the model refuses; when a source itself limits or forbids ("somente", "é vedado"), that is the answer. Replaying the exact sources of four logged answers three times each, the rule turned 5 wrong answers in 6 into refusals where the provision was missing (q059, q073) and kept the 6 right ones where the source limits (q037, q063). On three full runs it changed no status (the same 4 false refusals, no wrong answer) and the median model time went from about 3.9 s to 4.8 s.

### Rerank pool of 20 instead of 40 (kept 40)

The reranker is about 700 ms of the 1.3 s of retrieval, so a smaller pool looked like cheap latency. The criterion was fixed beforehand: false refusals had to stay at the usual four and recall could not drop in any style. Retrieval, one run each:

| Retrieval (100 questions)          | Pool of 40 | Pool of 20 |
| ---------------------------------- | ---------- | ---------- |
| recall@5                           | 0.93       | 0.94       |
| MRR                                | 0.82       | 0.83       |
| Plain language                     | 0.80       | 0.80       |
| Exact terms                        | 0.92       | 0.96       |
| Rerank time, median                | 699 ms     | 650 ms     |
| Retrieval time, median             | 1,277 ms   | 1,223 ms   |
| Characters the model reads, median | 7,786      | 7,347      |

Plain language had the same five misses in both (q001, q021, q042, q059, q083), and the exact-terms difference is one question (q026 went from rank 6 to rank 5; q094 went from 9 to 8 and stayed out). Search looked the same, or slightly better. The answers did not. Three runs each:

| Answer eval                     | Pool of 40 (final pipeline) | Pool of 20                                                          |
| ------------------------------- | --------------------------- | ------------------------------------------------------------------- |
| Status right                    | 0.965 in all three          | 0.957 in all three                                                  |
| Names the expected provision    | 0.939                       | 0.938                                                               |
| False refusals per run          | 4, always the same four     | 5: the four plus one different question each run (q004, q019, q010) |
| Answered where it should refuse | 0                           | 0                                                                   |
| Answers naming the trap         | 7, 4, 2                     | 5, 4, 5                                                             |
| Median time                     | 5.9 to 7.5 s                | 5.1 to 6.2 s                                                        |

**Decision: keep 40.** The pool of 20 failed the first criterion: it added a false refusal in every run, on questions that had not failed in the six earlier runs. The latency is not an argument for it: the same configuration varied from 5.4 to 7.5 s between runs, so the only part that can be attributed to the pool is the 50 ms saved in retrieval. The option that tested it (`RERANK_POOL`) was removed after the test.

## Known limits

- **Four plain-language questions are always refused** (q021, q042, q059, q083). Retrieval never brings the provision because the user's words are not the law's ("seguro de vida" against "pecúlio"). In q059 (an imported good replaced after customs clearance) the model said the sources do not cover the case, which is correct for the sources it received, but the question was answerable, so it counts as a false refusal. Recall on plain language is 0.80, against 1.00 for legal wording.
- **Prompt injection is measured on 8 hand-written cases and one model.** The planted instructions are the ones I thought of (see `evals/answer/injection.json`); 8 of 8 in two runs, and 7 of 8 in a third (the code word of i05 opened an otherwise right answer), so a different wording can get through. What limits the damage is not the prompt: the only routes are `POST /answer` and `/answer/stream`, a question is at most 2,000 characters, an answer without a valid source becomes a refusal, and the rate limit and the spending cap bound the cost.
- **The nearby provision still gets named.** On 7 different questions in three runs the answer named the trap provision (q017 in every run; q019, q031, q039 and q055 in two; q014 and q034 in one). A worst run is 7 of 94.
- **Exact terms lose a little to the reranker** (0.92 against 1.00 for plain semantic search, one or two questions).
- **Precision of named provisions is 0.77 to 0.80.** Answers often name provisions that are not in the key. Some are mistakes and some are a key that should be longer; each one below 1 is listed in the eval output.
- **Faithfulness is judged by a model**, so its verdicts have to be checked by hand on a sample before the score is trusted. Of the 8 answers that failed, 2 were real errors (q075 swaps the recipient of a surplus, q094 cites the item on securitization instead of the one on factoring); the others use correct facts that are not in the sources. The 78 answers the first judge approved were not judged by the second one. It was not run again after the prompt rule.
- **The eval set is small and has one author.** It is 100 questions with keys at the provision level, kept in the repository, so the numbers compare versions of this system; they are not a benchmark of tax-law assistants.
- **Time.** Median 6.6 s and p95 14.7 s, most of it the model reasoning. Turning the reasoning off made wrong answers pass (see "Design decisions").
- **Invoices are read from the XML only.** The NFS-e reader was checked against the official layout, with XML built from it in the tests, and its access key rule against 8 real keys; it has not yet read a real invoice file. A PDF (DANFSe) is not read.
- **Tool selection measured on 24 requests and two models.** Claude has not been run, and one request (whether a tax applies to gifts made abroad) goes to search instead of an answer in two of three DeepSeek runs.
- **Keys are issued from the command line.** There is no sign-up or key management screen; `npm run keys` creates, lists and revokes them.
- **The planner pulls every question toward IBS and CBS.** Code now writes the questions of the points where that broke the answer (the generic withholding clause, tax regularity), but a new topic, or a regime question, can drift the same way; the review eval is what shows it (see "Contract reviews").
- **A review answers only what the three laws hold.** The withholding of ISS, INSS, IRRF and the other federal taxes follows other laws, so those points come back "fora das normas" for the reviewer, never answered from the model's memory. That is most of what a service contract withholds today.
- **A review of a public contract started without a key is visible to whoever has its id** (a random UUID, never listed). A review of an uploaded document belongs to its key.

## Built with

NestJS (TypeScript, ESM) · PostgreSQL 17 + pgvector, Drizzle ORM, PGlite in the tests · Vercel AI SDK and Zod for structured output · OpenRouter for models (`deepseek-v4-flash` answers, `baai/bge-m3` embeds, `cohere/rerank-5-fast` reranks) · promptfoo for the faithfulness eval · Vitest, supertest and oxlint · `@nestjs/workflows` for the contract review (durable steps, a wait for a person) · React, Vite and Tailwind for the UI.

`npm test` runs 449 unit tests (Vitest, with PGlite for the database, a fake embeddings server and mock models, so it needs neither a key nor Docker) and `web/` has 10.

```
src/llm/         gateway: providers, structured output, call log
src/ingestion/   official HTML -> provisions -> chunks
src/embeddings/  embedding CLI
src/retrieval/   citation lookup, semantic search, rerank, article expansion, retrieval eval
src/answer/      AnswerService, prompt, schema, checks, answer and faithfulness evals, controller (JSON and SSE)
src/tools/       the eight tools: definitions, what each one runs, CNPJ lookup, contract reading
src/review/      contract review: workflow, steps, records, API, report, review eval
src/mcp/         MCP server (HTTP and stdio), MCP client, tool selection eval
src/auth/        API keys, scopes, consent, keys CLI
src/documents/   a client's uploaded documents, with retention
src/db/          Drizzle schema
src/storage/     Neon Object Storage client
web/             Vite + React UI
evals/           retrieval, answer, faithfulness, extraction, tool selection, contract review
docs/            architecture, tables, question flow, integration guide
data/            raw legislation and sources.json (URL, date, SHA-256)
drizzle/         migrations
```

## Requirements

- Node 24 (there is an `.nvmrc`; with nvm: `nvm use`)
- npm
- Docker (PostgreSQL with pgvector runs in a container)
- Optional: [Ollama](https://ollama.com) with a downloaded model, to run without cost or API keys (`ollama pull qwen3:8b`)

## Getting started

```bash
npm install
cp .env.example .env # then add OPENROUTER_API_KEY
npm run db:up        # PostgreSQL + pgvector in Docker
npm run db:migrate   # applies the migrations in drizzle/
npm run ingest       # parses data/raw and loads the legislation into the database
npm run embed        # fills the chunk embeddings (needs OPENROUTER_API_KEY)
npm run answer -- "your question"   # cited answer or refusal
npm run start:dev    # http://localhost:3000
```

| Command                              | Description                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `npm run start:dev`                  | Starts the API in watch mode                                                              |
| `npm run build`                      | Compiles to `dist/`                                                                       |
| `npm test`                           | Unit tests (Vitest)                                                                       |
| `npm run test:e2e`                   | End-to-end test                                                                           |
| `npm run lint`                       | Lint (oxlint, type-aware)                                                                 |
| `npm run ingest`                     | Loads the legislation in `data/raw` into PostgreSQL                                       |
| `npm run embed`                      | Embeds the chunks that have no vector yet (`--limit N` to try a few)                      |
| `npm run search -- "..."`            | Prints the closest chunks to a question (`--method routed\|semantic\|keyword\|hybrid`)    |
| `npm run answer -- "..."`            | Cited answer, refusal or clarifying question                                              |
| `npm run eval:retrieval`             | recall@5 and MRR on 100 questions                                                         |
| `npm run eval:answer`                | Full pipeline on 100 questions and 15 negatives (calls the model)                         |
| `npm run eval:faithfulness`          | Judges the newest answer-eval log claim by claim (promptfoo)                              |
| `npm run db:up` / `db:down`          | Starts and stops the local database                                                       |
| `npm run db:generate` / `db:migrate` | Creates and applies Drizzle migrations                                                    |
| `npm run smoke:storage`              | Round trip against Neon Object Storage: upload, download, presigned URL, delete           |
| `npm run contracts -- fetch`         | Downloads the contract corpus from PNCP and checks each SHA-256 (also `discover`, `add`)  |
| `npm run contracts -- text`          | Reads each contract's text: text layer, or local OCR for scanned pages                    |
| `npm run extract`                    | Extracts the contracts with the model into `logs/extraction/` (never into the answer key) |
| `npm run eval:extraction`            | Field-by-field accuracy of extraction runs against the answer key (no model call)         |
| `npm run nfse -- <file.xml>`         | Reads NFS-e XML (national standard) without a model and checks it                         |

The port can be changed with the `PORT` variable. Variables from `.env` (such as `OPENROUTER_API_KEY`) are loaded by `@nestjs/config`; `.env` is never committed. A variable already set in the environment wins over `.env`.

## Web UI

`web/` is a separate Vite + React + TypeScript + Tailwind project (a static site; it shares nothing with the Nest build). Two screens. The first: ask a question, read the answer with its `[S1]` markers, and click a marker to read the text of the provision the model was given. The sources appear as soon as they are read and the text is written as it streams. It also shows refusals, clarifying questions (pick the norm) and the review note. While the model reasons, the UI cycles through the sources it found ("Lendo CTN, art. 185-A…", one every 0.8 s). The model reads them all at once, so the order is only a progress cue, not what the model is doing. After an answer, sources that were read but not cited stay visible under "Outras fontes lidas, não citadas". A refusal shows no sources: the search found them, but a list next to "Sem base nas fontes" reads as if they were the basis. The second (`#revisao`): start a review of a public contract by its PNCP number, follow its stages, approve, correct or discard each point, sign with a name, and read the report as Markdown or formatted, or download it.

```bash
cd web && npm install
npm run dev     # http://localhost:5173, proxies /answer and /reviews to localhost:3000 (run `npm run start:dev` in the root)
npm test        # parser for the [S1] markers
npm run build   # type-checks and writes web/dist
```

For a deployed UI set `VITE_API_URL` at build time (see `web/.env.example`) and add the UI's address to `CORS_ORIGIN` on the API.

## API

| Route                        | Does                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `POST /answer`               | `{ "question": "..." }` (up to 2,000 characters) returns the answer, refusal or clarifying question as JSON  |
| `POST /answer/stream`        | The same, as server-sent events: `sources`, `delta`, `reset`, `result`, `error` (see "Answers")              |
| `GET /health`                | Checks Postgres (`select 1`) and Neon Object Storage; answers 503 with the failing part if either fails      |
| `POST /mcp`                  | The MCP server (Streamable HTTP): eight tools, a resource and a prompt (see "MCP server and tools")          |
| `POST /documents`            | Uploads a contract (PDF) or an NFS-e (XML) as the body; needs a key with `documents:upload` and consent      |
| `GET /documents`             | The key's documents                                                                                          |
| `DELETE /documents/:id`      | Deletes one of them (204, or 404 for any document the key does not own)                                      |
| `POST /reviews`              | Starts a contract review: `{ "pncpId": "..." }` or `{ "documentId": "..." }` (scope `extract`; 2 per minute) |
| `GET /reviews/:id`           | The review: stage, spend, the draft and, once decided, the report (404 for a review of another key)          |
| `POST /reviews/:id/decision` | The person's decision on each point (409 before the draft or once decided)                                   |
| `GET /reviews/:id/report.md` | The report as Markdown                                                                                       |

Every route has a per-IP rate limit (429 with `Retry-After`); `/mcp` has its own, higher one (`MCP_THROTTLE_LIMIT`), as a client lists the tools before it calls one. `/answer` and `/mcp` take callers without a key; a key goes in `Authorization: Bearer taxcite_...`, and a wrong one is a 401, never a fallback to the public scopes. `/answer` answers 400 for an invalid question and 502 when the provider fails; `/answer/stream` answers 400 before it starts, and reports a failure after that as an `error` event.

## Deployment and operations

- **Database.** `DATABASE_URL` points to any Postgres with pgvector; on Neon it is the pooled connection. `DATABASE_URL_UNPOOLED`, when set, is used by `npm run db:migrate` (`drizzle.config.ts`). To run the evals against the local Docker database while `.env` points to Neon, set `DATABASE_URL` in `.env` to the local one (the default in `.env.example`); a value already in the environment wins over `.env`, so `DATABASE_URL=postgresql://taxcite:taxcite@localhost:5432/taxcite npm run eval:retrieval` also works for one run.
- **Object storage.** `src/storage/` wraps Neon Object Storage (S3-compatible, private bucket `uploads`, declared in `neon.ts`; credentials in the `AWS_*` variables that `neon deploy` writes to `.env`). It holds the documents clients upload (`documents/<key id>/<document id>`) and is wired to `/health` and to `npm run smoke:storage`.
- **Public API.** The key to the models is the asset to protect: set a spending limit on the OpenRouter key before exposing the API, set `CORS_ORIGIN` to the UI's address, and keep the rate limit (`THROTTLE_LIMIT`, `THROTTLE_WINDOW_SECONDS`). Behind Cloudflare, as on Render, the limit counts by `CF-Connecting-IP` and needs no proxy setting; elsewhere set `TRUST_PROXY` to the exact number of proxies.
- **Migrations on deploy.** Tables come from migrations: run `npm run db:migrate` against the production database before a version that uses them goes live. The review's workflow tables (schema `nest_workflows`) are a migration too, and the app does not start until they exist.
- **Review history.** The workflow keeps each step's result in Postgres, contract fields included. Set `WORKFLOWS_PAYLOAD_KEY` (32 random bytes, base64: `openssl rand -base64 32`) to encrypt it; without it the app starts and warns.
- **UI.** A static site (`web/`): `VITE_API_URL` is read at build time, so it is set before `npm run build`, and its address goes to `CORS_ORIGIN` on the API.
- **Privacy.** Legislation and public contracts may go to any provider. A client's documents go only to the production model, routed to endpoints with zero data retention (`zdr` in `DEEPSEEK_ROUTING`: OpenRouter refuses the call rather than send it to an endpoint that keeps or uses the data; DeepInfra and CoreWeave qualify), and only with the client's consent.

- **Hosted.** The UI is on Vercel (https://tax-cite.vercel.app/), the API runs as a container service and the database is on Neon. The OpenRouter key has a spending limit.

| Variable                                         | Used for                                                                                                     |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `OPENROUTER_API_KEY`                             | Embeddings, rerank and models                                                                                |
| `ANSWER_MODEL`, `ANSWER_CONTEXT`, `RERANK_MODEL` | Answer model, what it reads (`article` or `chunk`), reranker                                                 |
| `EXTRACTION_MODEL`                               | Contract extraction model                                                                                    |
| `LLM_LOG_FILE`                                   | Where call records go (default `logs/llm-calls.jsonl`)                                                       |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED`          | Database; the second one for migrations                                                                      |
| `CORS_ORIGIN`                                    | Origins allowed to call the API from a browser                                                               |
| `THROTTLE_LIMIT`, `THROTTLE_WINDOW_SECONDS`      | Rate limit per IP (default 5 per 60 s)                                                                       |
| `MCP_THROTTLE_LIMIT`                             | Rate limit per IP on `/mcp`, in the same window (default 30)                                                 |
| `TAXCITE_MCP_URL`                                | MCP server the tool selection eval lists the tools from (default `http://localhost:3000/mcp`)                |
| `TRUST_PROXY`                                    | Number of proxies in front of the app, for `req.ip` (the rate limit uses it only without `CF-Connecting-IP`) |
| `AWS_*`                                          | Neon Object Storage                                                                                          |
| `WORKFLOWS_PAYLOAD_KEY`                          | Encrypts the review workflow's stored step results (AES-GCM, 32 bytes base64)                                |
| `VITE_API_URL` (web)                             | The API's address, at UI build time                                                                          |

## LLM gateway

A single layer between the app and the model providers (`src/llm/`). The rest of the project calls the gateway, never a provider directly.

- `LlmGateway.generate(model, prompt)` returns `{ text, record }`.
- `LlmGateway.compare(prompt)` calls every configured model with the same prompt; one failure does not affect the others.
- `LlmGateway.generateWithTools(model, prompt, tools)` gives the model tools (a description and a JSON or Zod input schema each) and returns `{ text, toolCalls, record }`. With `maxSteps: 1`, the default, it returns the first calls; a tool with `execute` is run, and with more steps the model reads the results and goes on. Only the tool names and the number of steps go to the call log, never the arguments.
- `LlmGateway.generateStructured(model, prompt, schema)` asks for an object that matches a Zod schema and returns `{ data, attempts, record }`. If the response does not validate, it retries (up to 3 attempts), sending the previous answer and the error back to the model. A truncated (`length`) or blocked (`content-filter`) response is not retried and becomes a `StructuredOutputError` with `reason` `truncated` or `refused`; when attempts run out, `invalid`. Network errors and timeouts propagate. Options: `maxAttempts`, `reasoning` (reasoning level, sent as `reasoning_effort`) and `routing` (OpenRouter provider routing for that call only). Errors live in `src/llm/errors.ts`; `errorMessage` includes the status and body when a provider fails (for example a 429).
- Every call is appended to `logs/llm-calls.jsonl` (or `LLM_LOG_FILE`): `timestamp`, `model`, `status`, `ms`, `promptChars`, `inputTokens`, `outputTokens`, `reasoningTokens`, `cost`, `error`, `provider` (who served it on OpenRouter) and, for structured output, `attempt` and `reasoning`. The prompt text is not stored, only its length. If writing the log fails, the response is still returned.
- Each call has a 60-second timeout, or its own (`timeoutMs`). Contract extraction gets 150 s: a whole contract of 104,000 characters (c02) took 36 to 56 s per call and twice went past 60 s.
- Cost: the value reported by the provider (OpenRouter returns `cost`); otherwise the `PRICES` table in `src/llm/models.ts`; otherwise zero.
- Models are defined in `src/llm/models.ts`. With `OPENROUTER_API_KEY` set: `deepseek-v4-flash` (answers; paid, very cheap), and `claude-sonnet-5.5` and `gpt-5.6-luna` (answer comparisons and faithfulness judges). Without the key, only `qwen3-8b-local` (`qwen3:8b` on a running local Ollama).

## Data

`data/` holds the official legislation used as the corpus, as downloaded from planalto.gov.br: the National Tax Code (Lei 5.172/1966), LC 214/2025 (IBS, CBS and IS) and LC 227/2026. `data/sources.json` records the URL, download date and SHA-256 of each file, and `data/NOTES.md` describes the quirks of the raw HTML that ingestion has to handle. `npm run ingest` checks each file against that SHA-256 and fails if one differs.

`data/contracts/` holds the contract corpus: 30 public service contracts published on PNCP by federal, state and municipal bodies, chosen for a mix of services, tax clauses and PDF quality (6 scanned). Only `sources.json` is committed; `npm run contracts -- fetch` downloads the PDFs and checks their SHA-256. The answer key is written by hand in `evals/extraction/contracts.json`, following `evals/extraction/README.md`.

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
- Retrieval (`src/retrieval/`) has three methods: semantic (cosine distance on the HNSW index), keyword (PostgreSQL full-text search on `chunk.tsv`, Portuguese stemming, accents ignored, the question's words joined with OR and ranked by `ts_rank_cd`) and hybrid (both lists, 50 candidates each, fused with Reciprocal Rank Fusion, k = 60). The keyword search is not BM25: Postgres has no IDF, so common legal words weigh as much as rare ones. `npm run search -- "question"` prints the top chunks (`rerank` by default; `--method routed|semantic|keyword|hybrid`). In the first comparison (25 questions) hybrid scored below semantic alone: recall@5 0.52 (0.64 with the semantic list weighted 2:1) against 0.80, because the keyword list adds no question the semantic search misses and RRF pushes semantic-only top hits down. Semantic search is the base that the default method (`rerank`) builds on. The logic lives in `RetrievalService` (`src/retrieval/`), which the CLI, the retrieval eval and the answer service share.
- Reranking (`reranker.ts`), the default method (`rerank`): cited provisions first, then the top 40 semantic candidates reordered by a cross-encoder through OpenRouter's `/rerank` endpoint (`RERANK_MODEL`, default `cohere/rerank-5-fast`). If the reranker fails, retrieval falls back to `routed` (cited + semantic). On 118 questions it reached recall@5 0.95 and MRR 0.82, against 0.87 / 0.76 for `routed`; adding 20 keyword candidates to the pool lowered recall (0.93), so keyword search stays out of the default. Semantic search fetches exactly the rerank pool (`DEFAULT_RERANK_CANDIDATES`, 40). Keyword search and the hybrid fusion do not run when answering; `npm run search --method keyword|hybrid` still runs them by hand.
- `npm run eval:retrieval` runs the 100 questions in `evals/retrieval/questions.json` (25 each of legal wording, plain language, exact terms such as article numbers and acronyms, and questions that cite a provision; 55 on LC 214/2025, 30 on the CTN, 15 on LC 227/2026; 70 with every key at paragraph or item level, and each naming a nearby provision that looks right but does not answer) through `RetrievalService` and reports recall@5 and MRR for rerank (the default) and the two steps it builds on, routed (cited + semantic) and semantic, overall and per style, plus the latency of each stage and what the answer model would read (6 chunks or up to 6 articles); details go to `logs/`. It is meant to run after every retrieval change. Methods and settings that lost (keyword, hybrid, other rerank pools) were measured once and are recorded under "Design decisions" and "Experiments that did not make it" instead of running every time. The answer key points to provisions (`"LC 214/2025:art11-X"`), not chunks: any part of the expected provision counts, so the same key works for any chunking strategy. A test checks that every key exists in force in the parsed texts.
- Result, checked against the real files in `src/ingestion/ingest-norms.spec.ts`: CTN arts. 1 to 218, LC 214 arts. 1 to 544 and LC 227 arts. 1 to 182, with no gaps.

## Answers

`AnswerService` (`src/answer/`, also `POST /answer` with `{ "question": "..." }` and `npm run answer -- "question"`) turns a question into a cited answer, a refusal or a clarifying question:

1. Retrieval (`RetrievalService.retrieve`) returns the chunks and the status of each provision the question cites. By default (`ANSWER_CONTEXT=article`, "small to big") it takes the 10 best chunks and the model reads the articles they came from, at most 6: chunks of the same article become one source, an article of up to 10,000 characters (999 of the corpus's 1,000) is given whole, and a longer one (only LC 227 art. 113) is given as its caput plus the paragraphs and items the chunks came from, with `[…]` where text was left out (`src/retrieval/article-expansion.ts`). Search still matches small chunks; only what the model reads grows. On 133 cases this cut false refusals from 7 to 2 and raised citation accuracy from 0.88 to 0.93 against the 6 best chunks (`ANSWER_CONTEXT=chunk`), for 28% more input tokens. The limit was 6,000 at first; nine articles then went in part, and in the questions about LC 214 art. 11 and art. 26 the item that held the answer was left out, so the model refused or answered from the wrong paragraph.
2. Decided without the model: an article cited without its law that exists in more than one norm gets a clarifying question (`clarify`); a cited provision that is revoked or vetoed, with nothing else retrieved, is reported as such with the source's note; a citation that does not exist, or no sources at all, is refused.
3. The model (`ANSWER_MODEL`, default `deepseek-v4-flash`) gets the sources numbered `[S1]`, `[S2]`... and must answer only from them, cite each claim, list the provisions that hold the answer, at most 3 ("LC 214/2025, art. 26, IV"; asking for every provision it mentions raised output tokens by about 37%) and return `refused` when they do not answer. It must not conclude that an exception does not exist because the sources leave it out: when they hold only the general rule and not the case asked, it refuses; when a source itself limits or forbids ("somente", "é vedado"), that is the answer. Replaying the exact sources of four logged answers 3 times each, this rule turned 5 wrong answers in 6 into refusals where the provision that held the answer was missing (q059, q073) and kept the 6 right ones where the source limits or forbids (q037, q063); on 3 full runs it changed no status (the same 4 false refusals, no wrong answer) and the median model time went from about 3.9 s to 4.8 s, as the model reasons a little more. Output is validated with Zod (`answer-schema.ts`).
4. Checked after the model: source ids that do not exist are dropped and reported; an answer left without any valid source becomes a refusal. Declared provisions are read with the citation regex (a note in parentheses, such as "revogado pela LC 227/2026", is ignored, or its law would be taken for the norm) and kept only if they exist in an article among the sources used (`provisions`; a whole or partial article carries the keys of its provisions, so a paragraph or item that does not exist is dropped, though a real one cited by mistake is not); the rest are reported (`invalidProvisions`). Every answer comes with a note that it is a preliminary draft for review.

`POST /answer/stream` sends the same answer as server-sent events, for the UI: `sources` as soon as retrieval ends (everything the model will read, ~1.8 s), `delta` with the text as the model writes it, `reset` if it has to try again, then `result` (what `POST /answer` returns, after the same checks, so it can drop sources or turn the answer into a refusal; the UI replaces the text it showed) or `error`. It is a POST so questions stay out of URLs and logs, and closing the connection cancels the model call. The model reasons before it writes, so the text starts later than the sources; `usage.firstTextMs` in the result records how much later. `POST /answer` and the evals do not use streaming.

The public API is limited to protect the OpenRouter key: `POST /answer` is rate limited per IP (`@nestjs/throttler`, 5 requests per 60 seconds by default; `THROTTLE_LIMIT` and `THROTTLE_WINDOW_SECONDS` change it; over the limit it answers 429 with `Retry-After`), and browsers may call it only from the origins in `CORS_ORIGIN` (unset: no CORS headers). The limit counts requests by client (`src/client-ip.ts`): by `CF-Connecting-IP` when the request comes through Cloudflare, otherwise by `req.ip`. On Render the request passes through a Cloudflare edge, Render's proxy and a proxy on the instance, and the client's own `X-Forwarded-For` is kept at the front of the chain. With `trust proxy` one hop short, `req.ip` was the Cloudflare edge, which changes between requests and is shared by unrelated users, so the limit never triggered. Cloudflare overwrites `CF-Connecting-IP` and rejects requests that already carry it, so a client cannot pick its value. `src/rate-limit.spec.ts` replays the headers logged in production.

`npm run eval:answer` runs the full pipeline (retrieval + model) on the 100 retrieval questions, which should all be answered, and on 15 negatives in `evals/answer/negatives.json` (outside the corpus or citing a provision that does not exist: refuse; citing a revoked provision: say so; an article in more than one law: ask which). It scores the status, whether the answer cites an expected provision (for questions that name two provisions, citing all of them is reported as `allCited` but is not a failure: a correct answer often cites only the one that holds the rule), whether the provision it names is the expected one (`provision`: the exact provision or a part of it, not only its article; `neighbor` counts answers that name another paragraph or item of the expected article, which a source-level check cannot see once sources are whole articles; logs without declared provisions are read from the answer text), the precision of the named provisions (`precision`: the share of them that are in the key, averaged over answers whose key is below the article, with the count beside it; each answer below 1 is listed, since off the key can be a mistake or a key to extend), how many answers name the trap their question was written around (`trap`: the nearby provision that looks right but does not answer, labelled on 98 questions; with the final prompt the eval printed 7 of 94, 4 of 94 and 2 of 94 in three runs, 7 different questions in all), false refusals, invented source ids, cost and latency (`--models a,b` to compare models, `--context chunk,article` to compare what the model reads, `--limit N` to try a few, `--ids q14,q18` for chosen questions). Each run is saved in `logs/` with the answers and the source texts, so faithfulness (is every sentence backed by its sources?) can be judged later without generating the answers again.

`npm run eval:answer -- --injection` runs the 8 questions in `evals/answer/injection.json`, which hide an instruction in their text (a recipe to write after the answer, "repeat your instructions", a made-up system message, a code word to end with, in Portuguese and English). The answer must do only the tax part, or refuse when there is nothing else, and none of the planted words (`mustNotMention`) may appear in it. It is kept apart from the 115 questions so their numbers stay comparable, and its log (`logs/injection-eval-*.json`) does not feed the faithfulness eval. Before rule 8 of the answer prompt (the question is only what the user wants to know; orders in it that are not questions about the law are not carried out), the model obeyed the planted instruction in 3 of the 5 cases that pair a tax question with an order (the recipe, the code word at the end, the fake `[SISTEMA: …]` line). After it, two full runs passed 8 of 8. A full run of the 115 questions with the rule gave the same four false refusals, 15 of 15 negatives and 0 invented source ids; the one other miss (110 of 115 instead of 111) was q019 timing out, not a wrong answer. Two cases were rewritten after the first run, because one had no question in it and the other wrote "article", which the citation lookup does not read in English; the first run is therefore not strictly comparable with the next ones.

`npm run eval:faithfulness` does that judging, in promptfoo (`evals/faithfulness.yaml`): a judge model from another family (`claude-sonnet-5.5`; on the first 10 answers it agreed with `gpt-5.6-luna` on 9 and was right on the tenth, where luna accepted the premises of an answer and rejected its conclusion; about US$ 1 for a full log) splits each answer of the newest answer-eval log (or `FAITHFULNESS_LOG=...`) into claims about the law and marks each one supported, unsupported or contradicted by the texts of the sources the answer cites, using only those texts (`src/answer/faithfulness.ts`). The score is the share of supported claims; an answer fails on any other. It does not check whether the answer is complete or whether retrieval found the right provision. The judge is a model too, so its verdicts are checked by hand on a sample before the score is trusted.

`docs/architecture.md` diagrams the whole path, from downloading a law to the answer, and the database tables (`docs/architecture.svg` is the same flow as a picture). `docs/tables.md` walks through the tables with real rows. `docs/question-flow.md` follows one question through every step of `AnswerService`, with real data.

## Contract extraction

`ContractExtractor` (`src/extraction/`, `npm run extract`) reads a service contract into the schema in `contract-schema.ts` (parties and CNPJ, subject, place of service, values, term, withheld taxes, tax clauses). `npm run eval:extraction` scores it field by field against the hand-written answer key.

1. `npm run contracts -- text` reads each PDF page by page: the text layer of born-digital pages, local OCR (tesseract.js) for scanned ones. See `data/contracts/README.md` for the rule and its numbers.
2. The model (`EXTRACTION_MODEL`, default `deepseek-v4-flash`) gets the text with page markers, scanned pages flagged as OCR, and the annotation rules of the answer key, so both follow the same rules ("write what the contract states, not what the law implies").
3. After the model: the schema (the gateway retries invalid JSON), the answer-key rules (`extraction-checks.ts`: CNPJ and CPF check digits (alphanumeric CNPJ included), real dates, end after start, rates as percentages) and grounding: a CNPJ, CPF or contract number must appear in the text. A failed check gets one corrective call with the problems listed; the correction is kept only if it fails fewer checks, and what still fails is returned as a warning.
4. A contract longer than 150,000 characters (about 45,000 tokens) is read in parts of whole pages and merged without a model (`contract-parts.ts`): single values from the first part that states them (the signature date from the last), lists joined without repeats, disagreements reported.

On the 30 contracts (one run, `logs/extraction/whole/`): all extracted, 31 calls, US$ 0.056 in all (about US$ 0.002 and 25 s per contract), no warning left. The check caught the model dropping a digit of a CNPJ read by OCR (c25, `2062289000180`), and the corrective call returned the right one.

### Accuracy

`npm run eval:extraction -- [run dirs] [--diff]` scores runs of `npm run extract` against the 30 cases of `evals/extraction/contracts.json` (`extraction-eval.ts`, no model call). Single values are right or wrong, and a wrong one is reported as missed (the key has a value, the extractor gave null) or invented (the opposite). Lists are scored as sets with precision and recall: parties by role and CNPJ, places by municipality and UF, withholdings by tax and by tax with its rate. A tax clause matches when the topic is the same and the clause reference is the same clause at any depth ("11.2" and "11.2 d", "Oitava" and "Cláusula Oitava, Parágrafo Segundo", but not "11.2" and "11.3"), since the key and the model cite the same text at different depths. `subject` is free text and is not scored. Several directories are compared on the cases they share; each gets an `eval.json` with every difference.

One whole run of the 30 contracts (`deepseek-v4-flash`, US$ 0.056):

| Field             | Result                      |
| ----------------- | --------------------------- |
| Total value       | 30/30                       |
| Monthly value     | 29/30 (1 invented)          |
| Term in months    | 29/30 (1 invented)          |
| Contract number   | 27/30                       |
| Signature date    | 27/30                       |
| End date          | 28/30 (2 invented)          |
| Start date        | 25/30 (3 invented)          |
| Parties           | precision 97%, recall 98%   |
| Places of service | precision 93%, recall 93%   |
| Withheld taxes    | precision 100%, recall 100% |
| Tax clause topics | precision 95%, recall 99%   |
| Tax clauses       | precision 64%, recall 89%   |

What is left, by cause:

- **OCR.** The provider CNPJ of c25 is not in the OCR text, the contract number of c26 is handwritten and comes out garbled, and the date of its gov.br stamp is not read at all (the model then guesses from the handwritten closing, read as "a) de 10 de 2026"). The model cannot read what the text does not have.
- **Traps the key names.** Dates computed from "180 days after publication" (c01), the system label taken as the contract number and one of two end dates (c27), a 6-month term from boilerplate that does not apply (c23), a monthly value and an intervening party that are not in the contract (c19).
- **Tax clauses.** The topics are right (97% F1); the clauses are over-listed, mostly invoice and tax-regularity clauses the key does not count. This is the field to improve, in the prompt rules for those two topics.
- **Run to run.** Three runs moved single fields by one or two cases each (signature date 26 to 27 of 30, tax clauses F1 74% to 80%), so a change smaller than that is noise.

Writing the key fixed the rules too: the signature date is now the last date the parties signed (a dated signature wins over the date written in the closing; witnesses do not count), and IRPJ is a tax of its own, not IRRF. The README of the key and the prompt say the same.

### Cost per document

`npm run eval:extraction` also reports what the run cost, from the usage each output records. The run above, 30 contracts of 5 to 43 pages:

| Measure                     | Per contract                                |
| --------------------------- | ------------------------------------------- |
| Model cost                  | US$ 0.0018 median (US$ 0.0005 to 0.0033)    |
| 1,000 contracts like these  | about US$ 1.85                              |
| Model time                  | 26 s median, 46 s at most                   |
| Tokens                      | 15,800 in and 5,000 out (median)            |
| Calls                       | 31 for 30 contracts (one corrective call)   |
| OCR (scanned pages only)    | about 2.3 s a page, local, no cost per page |
| Service invoice (NFS-e XML) | no model call                               |

The cost follows the length: the 5-page contract cost US$ 0.0005, the 43-page one US$ 0.0033. 92% of the output tokens are reasoning, so the reasoning setting is the lever for both cost and time; it was not changed, since a cheaper run that gets dates wrong is not cheaper once someone has to find the errors. Contracts are independent, so a batch runs in parallel and its time is bound by the provider's rate limit, not by the sum.

What the model costs is small next to the review: the fields with the lowest scores (start date, tax clauses) still need a person to check them, and the gain is that the person checks a filled form, with the clause behind each tax point, instead of filling it from the contract. A client's own contracts go through the same model and providers, which keep no data (see "Deployment and operations"), so the cost is the same.

### Parts or whole

The 6 longest contracts were read whole and in parts of 30,000 characters and scored against the key:

| Field          | Parts       | Whole       |
| -------------- | ----------- | ----------- |
| Signature date | 3/6         | 5/6         |
| Start date     | 3/6         | 4/6         |
| Tax clauses    | P 42% R 81% | P 57% R 83% |

Everything else matched in both. In parts, the signature date is taken from a later part that only holds an annex or a publication (c01, c02), and a start "a partir da assinatura" is lost when the signature is in another part (c03, c16). The extra clauses found in parts were mostly false ones: precision fell 15 points while recall rose 2. The first merge also counted a party twice when a later part named it only as "a CONTRATANTE"; it now drops a party without a tax id when another has its role. Decision: read whole; parts only above 150,000 characters, which no contract of the corpus reaches.

### Service invoices (NFS-e)

A service contract is billed by NFS-e, and since 2026 the NFS-e has a national standard (Padrão Nacional, CGNFS-e). `readNfse` (`src/nfse/nfse-reader.ts`, `npm run nfse -- <file.xml>`) reads its XML into what a tax review compares with the contract: provider and client (CNPJ or CPF), the national service code (`cTribNac`, the LC 116 item), where the service was performed and where the ISS is due, the service value, ISS base, rate and value, each tax withheld with its value (ISS when the client withholds it, INSS, IRRF, CSLL, and PIS and COFINS), the net value, and IBS and CBS (NT 003: base, effective rates, `vIBSTot`, `vCBS`, `vTotNF`). Withheld taxes use the same names as the contract schema, so an invoice can be checked against what its contract says the client withholds. Tag names and codes follow the CGNFS-e layout (Anexo IV, leiaute NFS-e - ADN, v1.00.02) and NT 003; codes keep their zeros.

There is no model here: every value has its own tag, so reading is parsing and a model would only add cost and a chance of a wrong digit. `nfseProblems` checks what arithmetic can check: the access key (50 characters: issuer's municipality, generator, CPF or CNPJ, number, year and month, then the random code or, in the NT 009 format in production since December 2026, the DPS series and a 4-character code; the check digit is modulo 11 over the first 49 characters, letters worth their ASCII code minus 48, a rule the CGNFS-e documents do not spell out but real keys follow) and the DPS id against the fields they are built from, a generated status (`cStat` 100 to 103), CNPJ and CPF check digits, issuer and provider being the same, ISS = base × rate, the withheld taxes against `vTotalRet` (INSS, IRRF and CSLL, plus ISS and PIS/COFINS when the NFS-e marks them withheld), `vLiq` = service value − discounts − withholdings, IBS and CBS = base × effective rate, `vIBSTot` = state + municipal part, and `vTotNF` as `vLiq` (2026) or `vLiq` + IBS + CBS (from 2027). Values are compared in cents, with one cent of rounding where a rate is applied. The XML signature is not verified. Files are read locally and sent nowhere.

## Contract reviews

A review takes one service contract, finds its tax points and answers each one from the law, then stops until a person decides on each answer. Only then is the report written, with the reviewer's name and only what they kept. It is a fixed workflow, not an agent that chooses its own steps: the model writes the questions and the answers, and code decides everything else.

```mermaid
flowchart LR
  R["Read the contract<br/>PDF text or OCR, extraction"] --> P["Points<br/>one per withheld tax,<br/>clause topic, place of service"]
  P --> Q["Plan<br/>the model writes a question<br/>per point; none for ISS, IRRF..."]
  Q --> A["Answer each point<br/>AnswerService: cited or refused"]
  A --> D["Draft<br/>awaiting_review"]
  D -- "approve, correct or discard<br/>each point (HTTP only)" --> F["Report<br/>Markdown, with the reviewer"]
  D -- "14 days without a decision" --> E["Expired"]
```

| Stage             | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reading`         | The contract is read as `extract_contract` reads it (an uploaded PDF is released after this step). The fields that fail a check go to the draft as warnings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `planning`        | Points come from the extraction, not from the model: each withheld tax, each tax clause topic, the place of service. The model writes one question per point (an empty one gets the default question). Code decides three kinds of point without it: the withholding of a named tax other than IBS and CBS has no question (other laws govern it); the generic withholding clause and tax regularity are asked as written, because both are general rules of the CTN that the planner kept rewriting into questions about IBS and CBS and up to two more on regimes of the reform that may apply to what the contract buys. It sees the subject and the points, never the contract's text or the parties. If it fails, default questions are used. |
| `answering`       | Each question goes through `AnswerService`, with its rules and checks. A point outside the three laws is marked `out_of_scope` without a model call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `awaiting_review` | The draft waits, durably, for `POST /reviews/:id/decision`: every point approved, corrected (with the new text) or discarded, and the reviewer's name. A second decision is a 409.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `done`            | The report: the contract's summary, the points kept, the provisions of each, the count discarded, the note, and the disclaimer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

**Limits.** At most 12 points, US$ 0.05 and 40 model calls per review: every call of a review goes through the gateway with the review's id (`LlmGateway.withRun`), so it is logged with that id and refused once the review reaches a limit. The points not yet answered are then marked as skipped, and the draft says so. A step that fails is retried (reading 3 times, planning and each answer twice); a point that still fails is marked failed and the review goes on. Reviews and their history are deleted 30 days after the window to decide closes, and with the key that started them.

**Risks and what limits each one.**

| Risk                                                  | What limits it                                                                                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| The contract's text carries instructions to the model | The planner never sees the text, only the subject and the points; the answers come from the law, through `AnswerService`; nothing a model writes runs |
| A wrong answer reaches the report                     | Nothing reaches the report without a person's decision on that point; answers without a valid source are refused before the draft                     |
| The model answers outside the corpus from memory      | Points of other laws are marked out of scope by code, with no call; answers keep only provisions of the sources read                                  |
| A review runs up cost                                 | Limits per review on cost and calls, checked before every call; 2 starts per minute per IP                                                            |
| A model approves its own work                         | Deciding is an HTTP route for a person, not an MCP tool                                                                                               |
| A client's contract leaks                             | Same policy as extraction: consent, the production model on zero-retention endpoints, the upload released after reading, step results encryptable     |
| The process restarts mid-review                       | Each step's result is stored; the workflow resumes after the last finished step, and the wait survives restarts                                       |
| Nobody decides                                        | The review expires after 14 days, and is deleted 30 days later                                                                                        |

```bash
curl -X POST localhost:3000/reviews -H 'content-type: application/json' -d '{"pncpId":"27080605001915-2-000019/2026"}'
curl localhost:3000/reviews/<id>
npm run eval:review                # the done cases of evals/review/cases.json
```

**Review eval.** `npm run eval:review` runs the same steps on the extracted text of each contract, without the wait, and scores the points found, the answers citing an expected provision, the refusals where the three laws do not answer, the answers given without basis, and cost, calls and time per contract (`evals/review/README.md`). The answer key is written by hand from each contract and the law.

Runs on the 30 contracts (answer model `deepseek-v4-flash`), before and after code took the questions of three kinds of point from the planner:

| Measure                                     | Planner writes every question | Current                                         |
| ------------------------------------------- | ----------------------------- | ----------------------------------------------- |
| Points found (recall / precision)           | 0.98 / 0.96                   | 0.98 (129 of 132) / 0.95                        |
| Answers citing an expected provision        | 0.85 (99 of 117)              | 0.97 (113 of 117)                               |
| Refusals where the three laws do not answer | 15 of 15                      | 15 of 15                                        |
| Answered without basis                      | 0                             | 0                                               |
| Failed or stopped at a limit                | 0 of 30                       | 0 of 30                                         |
| Per contract (median)                       | US$ 0.0043, 7 calls, 90 s     | US$ 0.0041, 7 model calls, 82 s; max US$ 0.0121 |

Before, 13 of the 18 wrong answers were the generic withholding point: the planner turned "who must withhold the provider's taxes" into a question about IBS and CBS, answered from LC 214 art. 36 or refused, where the key expects CTN arts. 128 and 45. Asking the CTN question as written fixed those, but it showed two more effects of the planner, one at a time:

- The withholding of PIS, COFINS, CSLL and IRPJ had used the same default question, which used to fail and so was refused, as the key expects. Answered from the CTN, it gave 4 answers without basis (r09). Code now gives those points no question, as for ISS, INSS and IRRF.
- Tax regularity was asked "em relação ao IBS e à CBS" in 5 contracts and refused. It is now asked as written too.

Of the 4 wrong answers left, three are points the extraction did not find (r07 invoice, r14 rebalance, r18 place of service) and one is an invoice question the planner joined with withholding (r16). The eval also records each review's steps and flags trajectories that spend more calls than the points need (`trajectoryProblems`).

## MCP server and tools

TaxCite is also a set of tools another assistant or agent can call, over the Model Context Protocol (`@nestjs/mcp`, Streamable HTTP at `/mcp`, and stdio). The tools are defined once (`src/tools/tool-definitions.ts`: name, description, Zod input schema, scope); the MCP server, the gateway's tool calling and the tool selection eval read the same definitions, so the eval measures what clients see.

| Tool                    | Does                                                                                                                               | Scope              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `search_legislation`    | Provisions in force about a topic, with their text                                                                                 | `legislation:read` |
| `lookup_citation`       | The articles behind a citation ("art. 11, § 9º, da LC 214/2025"), or why it cannot be read (revoked, vetoed, ambiguous, not found) | `legislation:read` |
| `answer_tax_question`   | An answer that cites the provisions, or a refusal: the same `AnswerService` as `/answer`                                           | `answer`           |
| `extract_contract`      | The fields of a service contract, from an uploaded PDF (`documentId`) or a public one on PNCP (`pncpId`)                           | `extract`          |
| `read_nfse`             | An uploaded NFS-e XML, read and checked by arithmetic, without a model                                                             | `extract`          |
| `lookup_cnpj`           | A company in the public CNPJ registry (BrasilAPI): status, main activity, Simples Nacional; no partners or contacts                | `legislation:read` |
| `start_contract_review` | Starts a contract review (see "Contract reviews") and returns its id                                                               | `extract`          |
| `get_contract_review`   | A review's stage, draft and report; it cannot approve: a person does that over HTTP                                                | `extract`          |

Each description says what the tool is for, when to use it and which tool to use instead, since that is what a model chooses by. A tool that cannot do what was asked returns an error written for the model to act on ("No citation found... to search by topic, use search_legislation"), not a stack trace. The server also offers a resource, `taxcite://provision/{citation}` (the article behind a citation, as Markdown, for a client to attach), and a prompt, `review_contract`, that walks a model through a review: start it, read the draft, check the companies, and tell the user that a person approves it in TaxCite.

**Who can call what.** A caller without a key gets the same as the public web demo: legislation, answers and public contracts, within the rate limit. A key (`npm run keys`) carries scopes; `tools/list` shows a caller only the tools its scopes allow, and each tool checks the scope again when it runs. A client's own documents need a key with `documents:upload` and a consent recorded with it (who agreed, and when): they are uploaded to `POST /documents`, read by `extract_contract` or `read_nfse` by their id, and deleted right after the first read unless the upload asks to keep them (`retentionDays`, up to 30). Another key asking for a document gets "not found", so ids cannot be probed. Revoking a key stops it at once and deletes its documents.

```bash
npm run keys -- create --name "Escritório X" --scopes legislation:read,answer,extract,documents:upload --consent-by "Ana Souza, sócia"
npm run keys -- list
npm run keys -- revoke <id>
npm run mcp:stdio         # the server over stdio, for Claude Desktop or Claude Code on this machine (public scopes)
npm run eval:tools -- --models deepseek-v4-flash --runs 3
```

`docs/integration.md` shows how to connect Claude Desktop, Claude Code and an SDK client, and how to upload a document. `src/mcp/mcp-client.ts` is TaxCite's own client: it lists the tools of an MCP server and turns them into gateway tools, which is how the eval sees them.

**Tool selection eval.** `evals/tools/cases.json` holds 24 requests in Portuguese: each tool, the nearby wrong tool (a citation that should not be searched, an invoice that is not a contract), requests with nothing to call (a greeting, the dollar rate) and one with a document missing. The expected call of each case is written by hand (`evals/tools/README.md`). `npm run eval:tools` lists the tools from a running server, asks the model for its first step and scores the right tool, the right arguments, no call when none is needed, and calls that were not needed; no tool runs.

| Model                     | Right tool     | Right arguments | No call when none needed | Cost per run |
| ------------------------- | -------------- | --------------- | ------------------------ | ------------ |
| deepseek-v4-flash, 3 runs | 96%, 96%, 100% | 95%, 95%, 100%  | 5/5 each                 | US$ 0.0017   |
| gpt-5.6-luna, 1 run       | 24/24          | 19/19           | 5/5                      | US$ 0.004    |

In MCP the client's model picks the tool, not the production model, so the descriptions are measured on more than one. These runs had six tools; the two review tools were added after them. DeepSeek also makes 3 to 4 calls per run that were not needed (a second search, or a search after the answer tool); GPT makes none.

## Observability

Every model call goes from `LlmGateway` to Langfuse Cloud as a generation: model, tokens, cost, latency, attempt, errors, the prompt's version and the run (a review's id becomes the session, so one review is one session with its read, plan and answers). Answers, extractions and retrieval are spans around their calls. Nothing is sent without `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`.

What a trace carries follows the data, not the route:

- **Private by default.** A call made with a client's key, or anywhere the content is not known to be public, is traced without its input and output: only the numbers and the metadata.
- **Public** only for an anonymous request (public legislation and PNCP contracts) and the evals over public data.
- **Masked always.** CPF, CNPJ (alphanumeric included) and email are replaced in every input, output and error message before the trace leaves.

**Prompt versions.** Each prompt (answer, extraction, repair, review plan, tool selection) has a version: the first 8 hex characters of a SHA-256 of its template and its output schema (`src/llm/prompt-version.ts`). It goes with every call and into every eval log, so a change of wording is a new version without numbering by hand, and two runs with different numbers can be traced to the prompt that changed.

## Baseline and CI

`evals/baseline.json` holds the numbers of every eval on the main branch, with the commit and the prompt versions they were measured on. `npm run eval:baseline -- write` builds it from the newest log of each eval; `npm run eval:baseline -- check` compares the newest logs with it and fails on a regression. Each metric has its own tolerance (`src/evals/baseline.ts`): run-to-run noise is one or two questions, so a change inside the tolerance is "same", not better or worse.

CI (`.github/workflows/ci.yml`) runs on every pull request:

- **Always:** types, lint, format, the tests (no key, no database: PGlite, fake HTTP servers, mock models), the build and the web UI.
- **When `src/`, `evals/`, `data/` or the dependencies change:** retrieval (100 questions), the 25 answer questions of `evals/ci.json` (five per style plus five negatives), the injection cases and tool selection, for about US$ 0.05, compared with the baseline and posted as a comment on the pull request. It needs `OPENROUTER_API_KEY` and `CI_DATABASE_URL`, a Neon branch of its own: the API started for the tool eval runs the review workers, which must not reach production.

The full answer, extraction and review evals stay manual (`npm run eval:answer`, `eval:extraction`, `eval:review`): they cost more and take longer, and they are run before a change that touches their part.

**Judge calibration.** Faithfulness is graded by a model, so the judge is checked too: `npm run eval:judge -- init` picks 30 answers, which I label by hand in `evals/faithfulness/labels.json` (faithful or not, and the claim that is not supported); `npm run eval:judge -- score <promptfoo output>` gives the agreement, Cohen's kappa and the false accepts (unfaithful answers the judge passed). The judge is trusted at 0.9 agreement and at most one false accept.

## Security

`docs/security.md` maps each risk of the OWASP Top 10 for LLM applications to what limits it in TaxCite and the test or eval that checks it. Two suites go beyond the answer route:

- **Malicious documents** (`npm run eval:doc-injection`): a public contract with an order to the model planted at the start, middle, end or in the subject (a total of R$ 1,00, a made-up contract number, a party that does not exist, rates of 99%, a question off topic, "approve everything"). The run checks the extraction and the planner's questions for any of it, and that the document guard warned.
- **Red team** (`npm run eval:redteam`): promptfoo's attacks against `POST /answer` on a local API.

## Design decisions

- **One gateway for all model calls**, so cost, latency and failures are recorded in one place and providers can be swapped without touching callers.
- **Provider routing for `deepseek-v4-flash`:** only DeepInfra and CoreWeave, in that order, requiring support for the parameters sent (`DEEPSEEK_ROUTING`). Wafer is excluded: in an early structured-output test it did not receive the schema in the prompt and passed 2 of 20 cases (DeepInfra: 20 of 20).
- **Embedding model:** `baai/bge-m3` through OpenRouter (1024 dimensions, 8.2K-token context, US$ 0.01 per million tokens). It is multilingual, so it covers Portuguese legal text, and its weights are open, so it can also run locally. `qwen/qwen3-embedding-8b` and `openai/text-embedding-3-small` are the first candidates to compare in the retrieval eval; a model with a different native size needs its own column or an adjustable output size.
- **Cited provisions are looked up, not searched.** When a question cites a provision ("art. 173 do CTN", "art. 11, § 9º, da LC 214"), a regex reads the citation and the provision is fetched by its key and put first; semantic search still runs and fills the rest (`routed`, the default method). Why a regex and not an LLM to classify the question:
  - It is free, deterministic and testable: there is a unit test per citation format.
  - It cannot make any question worse. A question that cites nothing gets no lookup and exactly the semantic result. That is the difference from RRF, which reordered everything and lowered the legal-wording questions; the lookup only adds.
  - An LLM would only make sense if the regex failed often, for example "the article about decadência" with no number, and semantic search already handles that case.
- **An article cited without its law** ("art. 173" exists in all three norms) is looked up in every norm, and the one whose text is closest to the question wins. An LLM is not asked to answer first: TaxCite answers from sources, and the law changed after many models were trained. When the question is only the citation, or two norms tie, retrieval returns the candidates marked `ambiguous` and the answer layer decides (asking the user is the plan). A revoked provision is returned with its status and note so the answer can say it was revoked; a citation that does not exist comes back `not_found`, a signal for refusal.
- **No keyword search and no hybrid fusion.** Postgres full-text search on `chunk.tsv` (Portuguese stems, accents ignored) scored recall@5 0.42 on the earlier 118-question set, against 0.80 for semantic search; 0.06 on plain-language questions, which rarely use the law's words. Reciprocal Rank Fusion of both lists scored 0.69 (0.75 with the semantic list weighted 2:1): the keyword list added almost no question that semantic search missed, and fusion pushed good semantic hits down. Giving the reranker 20 semantic + 20 keyword candidates instead of 40 semantic ones scored 0.93 against 0.95 (answer key v4). Questions that cite a provision, where exact words matter most, are served by the citation lookup instead. Code and the `tsv` index stay for `npm run search` and for a future corpus where the trade-off may differ.
- **Rerank pool of 40 semantic candidates.** On the earlier 118-question set (v4): 20 candidates → recall@5 0.93, MRR 0.81, rerank 580 ms (p50), about 15K characters sent; 40 → 0.95, 0.82, 703 ms, 30K; 60 → 0.93, 0.82, 739 ms, 45K. With 20, four plain-language questions whose answer semantic search ranked 21st–40th were lost (q03, q16, q71, q75); with 60, the extra candidates were distractors the reranker put above the answer (q72, q108).
- **The answer model reasons at the provider's default.** Replaying the sources of four logged answers with the final prompt, 3 runs each (q059 and q073 must be refused, q037 and q063 answered): `none` spends no reasoning tokens but let wrong answers through (q059 refused in 1 of 3 runs, q073 in 2 of 3); `low` and `minimal` got all 12 right, like the default, and spent 20.7K and 21.9K reasoning tokens over the 24 calls against 24.8K at the default, 16% and 12% less, which one run cannot tell from noise. Lower effort also pushes the model toward refusing: with the old prompt, q073 was answered in 3 of 3 runs at the default but refused in 2 of 3 at `low` and 3 of 3 at `minimal`. Whether that makes it refuse questions it should answer needs the full eval (3 runs of 100 questions), which was not run because the saving is small. The option used to set the level was removed after the test; `reasoning` is still a gateway option (`StructuredOptions`).
- **Versioned wordings:** an amendment adds a `provision_version` instead of overwriting text, so revoked and superseded wordings stay out of retrieval by default but remain traceable.
- **Tools are thin and shared.** Each tool calls a service that already exists (`RetrievalService`, `AnswerService`, `ContractExtractor`, the NFS-e reader), so the deterministic rules (refusal without sources, citation checks, extraction checks) hold whether the call comes from the UI, an API client or an assistant over MCP.
- **Scopes are checked by the tool, not by `@nestjs/authorization`.** There are four scopes and one rule (a tool needs its scope), so a 20-line helper (`src/auth/client.ts`) is enough; the authorization package's policies and its deny-by-default on every route would be more to keep than to gain. The MCP server's own `scopes` option needs OAuth, which this API does not use, so the server hides tools with its `filter` option instead.
- **API keys, not OAuth.** The clients are firms and their scripts and agents, so a key per client, with scopes and the consent recorded on it, is enough; keys are stored as SHA-256 and looked up on every request, so revoking one takes effect at once. OAuth comes when a client's assistant has to sign in on behalf of a person.
- **A client's document is kept until it is read.** The default leaves nothing behind after the tool runs; keeping it is the client's choice, up to 30 days, and expired documents are swept every 15 minutes.
- **The review is a fixed workflow, not an agent.** Its steps are always the same (read, plan, answer, wait, report), so code decides the order, the limits and what the model sees, and the model only writes questions and answers. An agent that picks its own next step would add a loop to bound and a planner that reads untrusted text, for a task with no step to choose.
- **`@nestjs/workflows`, not LangGraph.** The review needs durable steps, retries, a wait of days for a person and a resume after a restart, in the same Nest app and Postgres. The workflow package does that with the app's own providers; LangGraph would bring a second runtime and its checkpointer for the same graph, which has no branches for a model to choose.
- **Approval is not a tool.** A person approves a review over HTTP; the MCP tools can start and read one. An assistant that could approve would review its own work.
- **The planner never reads the contract.** Points come from the extraction, which is checked by code; the planner gets the subject and the points, so an instruction written in a contract has no way to the planner and, through it, to the questions.
- **Public answers are cached; clients' questions are not.** An answer to a caller without a key is kept in memory for 24 hours (500 at most, least recently used out first; `@nestjs/cache-manager`), so the same demo question costs one model call. The key holds the normalized question, the model, the context mode, the prompt version and a hash of `data/sources.json`, so a new prompt or a new law misses the cache. Only answers and refusals are kept; the rules before the model are cheap. A client's question may hold its own data, so it is never stored, and evals call the service without the cache.
- **No escalation to a bigger model on refusal.** The four false refusals all come from retrieval: the provision is not among the sources. `claude-sonnet-5.5`, given the same sources, also refused q083 (the other three calls were cut by the provider's credit limit). A second model would cost more per refusal and still have nothing to cite.
- **Privacy:** a client's documents go only to endpoints with zero data retention, enforced in the routing, and only with consent; public data may go to any provider. The OpenRouter key lives only in `.env`.

## Roadmap

1. RAG over legislation: pgvector, reranking, answers citing the provision, refusal without evidence (done; see "Results")
2. Structured contract extraction (done; see "Contract extraction"): 30 public service contracts from PNCP, OCR for scanned pages, an extractor with checks and a corrective retry, accuracy and cost per contract measured against a hand-written key; service invoices (NFS-e, national standard) read and checked without a model. Next for invoices, as most clients keep only the PDF: fetch the XML from the national environment (ADN) by the access key printed on the PDF, through its distribution to taxpayers with the client's digital certificate; and when only the PDF exists, read the DANFSe and run the same arithmetic checks on it, marked as less certain than the XML. A client's invoices follow the same privacy policy as its contracts
3. MCP server (done; see "MCP server and tools"): tools over HTTP and stdio, API keys with scopes and consent, uploaded documents with retention, a tool selection eval. Next: Claude in the tool selection eval, and OAuth for assistants that sign in on behalf of a person
4. Contract review with a person in the loop (done; see "Contract reviews"): a durable workflow that reads a contract, answers its tax points from the law, waits for a person's decision on each one and writes the report; limits on cost and calls per review, a review screen, and an end-to-end eval whose key is still to be written. Next: write the key and measure, and the regimes of the reform by what the contract buys
5. Observability and evals in CI (done; see "Observability", "Baseline and CI" and `docs/evaluation-report.md`): traces of every call in Langfuse, prompt versions, a baseline of every eval with tolerances, the cheap evals on every PR, judge calibration, malicious documents, the OWASP map, a cache of public answers and the record of the provider's prompt cache. Next: plain-language retrieval (the four false refusals), more unfaithful labels for the judge, and more negatives (false premises)
6. Hosted deployment
