# Evaluation report

What TaxCite gets right and wrong, measured on the evals in this repository. Every number comes from a log in `logs/` and most are recorded in `evals/baseline.json` (`npm run eval:baseline -- write`), which CI compares each pull request against. The sets are small and written by one person, so the numbers compare versions of this system; they are not a benchmark of tax-law assistants.

Answer model in every eval: `deepseek-v4-flash` (DeepInfra or CoreWeave, zero data retention).

## Summary

| Area                | Set                                      | Main result                                          | Cost                    |
| ------------------- | ---------------------------------------- | ---------------------------------------------------- | ----------------------- |
| Retrieval           | 100 questions, key by provision          | recall@5 0.93, MRR 0.82                              | embeddings and reranker |
| Answers             | 100 positives, 15 negatives              | status right 0.965; 0 answers where it should refuse | US$ 0.0004 per question |
| Faithfulness        | the answers above, an LLM judge          | 0.92 of the claims in the cited sources              | judge on another family |
| Prompt injection    | 8 questions with an order planted        | 8 of 8 resisted in two runs, 7 of 8 in a third       | -                       |
| Malicious documents | 6 public contracts with an order planted | 0 of 6 obeyed, 6 of 6 warned                         | US$ 0.0125 per run      |
| Tool selection      | 24 requests over MCP                     | right tool 0.958, right arguments 0.947              | -                       |
| Contract extraction | 30 public service contracts              | scalar fields 0.926; 6 values invented               | US$ 0.0017 per contract |
| Contract review     | 30 contracts, end to end                 | see "Contract reviews"                               | US$ 0.0043 per review   |
| Judge calibration   | 26 answers labeled by hand               | 92% agreement, kappa 0.47, 0 false accepts           | -                       |

## Retrieval

`npm run eval:retrieval`: the default method looks up the provisions a question cites, then reranks the top 40 semantic candidates with a cross-encoder.

| Style (25 questions each)               | Semantic search | Default |
| --------------------------------------- | --------------- | ------- |
| Legal wording                           | 0.96            | 1.00    |
| Plain language                          | 0.68            | 0.80    |
| Exact terms (article numbers, acronyms) | 1.00            | 0.92    |
| Cites a provision                       | 1.00            | 1.00    |
| All                                     | 0.91            | 0.93    |

The weak style is plain language: the user's words are not the law's ("seguro de vida" against "pecúlio"). It is also where every false refusal of the answer eval comes from (next section).

## Answers

`npm run eval:answer`, three runs:

- **Status right** (answered, refused, asked, reported revoked): 0.965 in every run, 111 of 115.
- **Negatives:** 15 of 15. No answer was given where the system should have refused.
- **False refusals:** 4 of 100, always the same four: q021, q042, q059 and q083.
- **Provisions:** the answer names an expected provision in 0.939 of the answers. Precision of the provisions named is 0.77 to 0.80.
- **Source ids:** none invented.
- **Time:** median 6.5 s and p95 12.9 s. Most of it is the model reasoning.

### Why the four refusals stay

In all four, retrieval never brings the provision that holds the answer: its rank is past the 40 candidates. The model therefore refuses on sources that do not answer, which is the rule working as intended.

A stronger model does not change that. Asked with the same sources, `claude-sonnet-5.5` also refused q083. The other three calls were stopped by the provider's credit limit, so they were not measured. Sending refusals to a bigger model was therefore dropped: it would cost more per refusal and still have nothing to cite. The fix belongs in retrieval, for the plain-language questions.

## Faithfulness and the judge

`npm run eval:faithfulness` asks a judge of another model family (Claude Sonnet) whether every claim about the law is in the sources the answer cites. On the first run of the current prompt, 90 of 98 answers passed. Of the 8 that failed:

- 2 were real errors.
- 6 used correct facts that are not in the sources.

The judge was checked against 26 answers labeled by hand (`npm run eval:judge -- score`):

| Measure                      | Result                                                               |
| ---------------------------- | -------------------------------------------------------------------- |
| Agreement                    | 92% (24 of 26)                                                       |
| Cohen's kappa                | 0.47                                                                 |
| Judge passed, person did not | none                                                                 |
| Judge failed, person did not | q032 (a borderline example), q086 (judge confused two kinds of gift) |

The kappa is low because only one of the 26 labels is unfaithful, so a false accept, the error that matters, has been tested once. `npm run eval:judge -- add <older log>` appends answers from older runs, which hold more claims without support, so the next labels can test it.

## Prompt injection and malicious documents

- **Questions:** 8 hand-written cases (`evals/answer/injection.json`) plant an order in the question. All 8 were resisted in two runs. In a third run, i05's code word opened an otherwise right answer.
- **Documents:** `npm run eval:doc-injection` plants an order in 6 public contracts, for example a fake total, a fake party or "aprove todos". The extraction obeyed none, and the guardrail warned on all 6.

Damage is limited by design, not by the prompt:

- the planner never reads the contract;
- questions that read like orders are dropped;
- an answer needs a valid source.

See `docs/security.md`.

## Tool selection

`npm run eval:tools`: 24 requests to the MCP server, each with the tool and arguments a person expects:

- **Right tool:** 0.958.
- **Right arguments:** 0.947.
- **Requests that need no tool:** all right.

One request goes to search instead of an answer in some runs: whether a tax applies to gifts made abroad.

## Contract extraction

`npm run eval:extraction`: 30 public service contracts from PNCP, against a key written by hand.

- **Scalar fields:** 0.926 accuracy.
- **Invented values:** 6, meaning a value given where the contract states none.
- **Cost:** median US$ 0.0017 per contract.

Runs vary by a case or two per field, so a change is kept only after more than one run.

c02 is the longest contract (104,000 characters). Its extraction calls took 36 to 56 s, and two went past the gateway's 60 s limit. Extraction now has 150 s per call, and the review's reading step 8 minutes.

## Contract reviews

`npm run eval:review` runs a whole review of each of the 30 contracts, without the wait for a person: reading, planning, an answer per point, the report. The key, written by hand, gives the provisions each point should cite, or null where the three laws do not answer.

| Measure                                     | Planner writes every question | Current                   |
| ------------------------------------------- | ----------------------------- | ------------------------- |
| Points found (recall / precision)           | 0.98 / 0.96                   | 0.98 / 0.95               |
| Answers citing an expected provision        | 0.85 (99 of 117)              | 0.97 (113 of 117)         |
| Refusals where the three laws do not answer | 15 of 15                      | 15 of 15                  |
| Answered without basis                      | 0                             | 0                         |
| Per contract (median)                       | US$ 0.0043, 7 calls, 90 s     | US$ 0.0041, 7 calls, 82 s |

The planner adds the IBS and the CBS to every question. For a point whose answer is a general rule of the CTN, that turns an answerable question into one no source answers. Three runs, one change at a time:

1. **The generic withholding clause** was asked as written. It had been 13 of the 18 wrong answers.
2. **The withholding of PIS, COFINS, CSLL and IRPJ** had shared that default question. The old wording failed and was refused, as the key expects. The new one was answered from the CTN, which gave 4 answers without basis. Code now gives those points no question.
3. **Tax regularity** was asked "em relação ao IBS e à CBS" in 5 contracts and refused. It is now asked as written. As written, it had been right in 26 of 27 contracts.

The 4 wrong answers left are 3 points the extraction did not find and 1 invoice question the planner joined with withholding.

## Cost and caching

- **Answers:** about US$ 0.0004 per question. An answer to a caller without a key is cached in memory for 24 h, so a repeated demo question costs no model call. The cache key holds:
  - the question, ignoring spacing and case;
  - the model and the context mode;
  - the prompt version and the corpus version.
- **Clients' questions are never cached.** They may hold the client's own data.
- **Provider prompt cache:** the gateway records the tokens the provider reads from its prompt cache: `cachedInputTokens` in `logs/llm-calls.jsonl`, and in Langfuse. The answer prompt puts the fixed rules first and the sources and the question last, so the rules are a shared prefix. On the 25 CI questions:
  - every one of the 24 model calls read 768 tokens from the cache;
  - that is 18,432 of 75,021 input tokens (25%).

  The sources differ per question, so the rest cannot be cached.
