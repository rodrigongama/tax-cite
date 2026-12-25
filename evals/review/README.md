# Contract review: answer key

`cases.json` holds, for each of the 30 contracts in `data/contracts/`, the tax points a review should find and the provisions that answer each one. `npm run eval:review` runs the review on each done case (reading, planning and answering, the same code as `POST /reviews`, without the wait for a person) and scores it against this key. Each case is written by hand from the contract and the law, never copied from a model output, a review draft or the PNCP registry.

## Writing a case

1. Open the contract PDF (`npm run contracts -- fetch` once) and its answer key in `evals/extraction/contracts.json`.
2. List the points the review should raise in `expected.points`, by key:
   - `withholding:<TAX>` for each tax the contract says the client withholds (`withholding:ISS`, `withholding:IRRF`, `withholding:IBS`...), the same taxes as the extraction key's `withholdings`;
   - a tax clause topic (`price_includes_taxes`, `simples_nacional`, `invoice`, `tax_regularity`, `tax_reform`, `tax_change_rebalance`, `withholding` for a clause that withholds "as the law requires" without naming taxes) for each topic of the extraction key's `taxClauses`;
   - `service_location` when the contract names where the service is performed.
3. For each point, write what its answer should cite:
   - a list of provision keys, `"<norm>:<key>"` as in `evals/retrieval/questions.json` (`"LC 214/2025:art11"`, `"CTN:art205"`). The answer is right when it cites any of them or a part of one (a paragraph or item under an article). Prefer the article or paragraph that holds the rule; read its text before writing the key;
   - `null` when the CTN, LC 214/2025 and LC 227/2026 do not answer it (ISS, INSS, IRRF and the other federal withholdings follow other laws). The right result is then `out_of_scope` or a refusal, and an answer citing a provision counts against the review.
4. Write in `notes` why a point is in or out when it is not plain, and set `status` to `done`.

`npm test` runs `src/review/review-cases.spec.ts`, which checks the file against the manifest: known contracts, known point keys, provisions in force in the parsed corpus, and no done case without `expected`. Cases with `status: "todo"` are skipped by the eval.

## What is scored

| Metric                 | Meaning                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| Point recall           | Expected points the review raised.                                                                             |
| Point precision        | Points raised that the key lists. The regime questions the planner adds (`regime-1`, `regime-2`) are left out. |
| Right answers          | Answerable points answered citing an expected provision.                                                       |
| Right refusals         | Points the norms do not answer that the review left unanswered (out of scope or refused).                      |
| Answered without basis | Points the norms do not answer that the review answered anyway. The number to keep at zero.                    |
| Cost, calls, time      | Per contract, median and maximum; a review stops at the limits in `REVIEW_LIMITS`.                             |

The eval reads the extracted text in `data/contracts/text/` (`npm run contracts -- text`), so it needs no OCR, and calls the production model: under US$ 0.01 per contract. Runs vary by a point or two, so compare more than one run before keeping a change.
