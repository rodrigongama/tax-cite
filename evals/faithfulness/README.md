# Faithfulness: the judge and its labels

`npm run eval:faithfulness` asks a judge model whether every claim of an answer is backed by the text of the sources it cites. The judge is a model too, so before its score is trusted it is checked against answers labeled by hand: `labels.json`.

## Writing the labels

1. `npm run eval:judge -- init` picks 30 answered cases from the newest answer-eval log (or the log given), spread over the question styles, and writes `labels.json` with each case's question, answer and the full text of its sources, every case `todo`. It refuses to overwrite a file that has done cases.
   `npm run eval:judge -- add <older answer-eval log> [--size 10]` appends answers of an older run (their ids end in `~<date of the run>`), keeping the labels already written. The current answers are almost all faithful, so the judge's false accepts can only be tested with answers that are not: older runs, before the current prompt rules, have more of them.
2. For each case, read the answer against the sources only, not against what you know of the law:
   - `faithful: true` when every claim is in a source's text, said or plainly implied;
   - `faithful: false` when at least one claim is not, and write each such claim in `unsupported`, as the answer says it;
   - `notes` for a case on the line (a claim that is a fair summary of two provisions, a rate given without the paragraph that holds it).
3. Set `status` to `done`. Never fill a label from a judge's verdict, and never copy one from another run.

`npm test` runs `src/answer/judge-calibration.spec.ts`, which checks the file's shape: a done case has `faithful`, and an unfaithful one names what is not supported.

## Scoring the judge

```bash
FAITHFULNESS_CASES=evals/faithfulness/labels.json npm run eval:faithfulness -- --filter-providers sonnet -o logs/judge-labels.json
npm run eval:judge -- score logs/judge-labels.json --judge sonnet
```

With `FAITHFULNESS_CASES`, `eval:faithfulness` grades the done cases of the labels instead of a log. `score` gives:

| Metric        | Meaning                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| Agreement     | Cases where the judge's verdict is the label.                                                |
| Cohen's kappa | Agreement above what chance gives, with the share of faithful answers as it is.              |
| False accepts | Unfaithful answers the judge passed: the error that hides a problem, so the one to keep low. |
| False rejects | Faithful answers the judge failed.                                                           |

The judge is trusted at 0.9 agreement or more and at most one false accept (`TRUST` in `judge-calibration.ts`). A judge below that is not used for the faithfulness number in the README; try the other judge, or change the judge prompt and score it again on the same labels.
