// promptfoo test generator: one case per answered question of an answer-eval
// log. FAITHFULNESS_LOG picks the log; by default the newest in logs/.

export default async function faithfulnessTests() {
  const { latestAnswerLog, loadFaithfulnessCases } =
    await import('../../dist/answer/faithfulness.js');
  const path = process.env.FAITHFULNESS_LOG || latestAnswerLog('logs');
  console.log(`Judging the answers in ${path}`);
  return loadFaithfulnessCases(path);
}
