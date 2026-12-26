// promptfoo test generator: one case per answered question of an answer-eval
// log. FAITHFULNESS_LOG picks the log; by default the newest in logs/.
// FAITHFULNESS_CASES=evals/faithfulness/labels.json judges the answers labeled
// by hand instead, to calibrate the judge (npm run eval:judge).

export default async function faithfulnessTests() {
  if (process.env.FAITHFULNESS_CASES) {
    const { labeledJudgeCases, loadLabels } =
      await import('../../dist/answer/judge-calibration.js');
    console.log(`Judging the labeled answers in ${process.env.FAITHFULNESS_CASES}`);
    return labeledJudgeCases(loadLabels(process.env.FAITHFULNESS_CASES));
  }
  const { latestAnswerLog, loadFaithfulnessCases } =
    await import('../../dist/answer/faithfulness.js');
  const path = process.env.FAITHFULNESS_LOG || latestAnswerLog('logs');
  console.log(`Judging the answers in ${path}`);
  return loadFaithfulnessCases(path);
}
