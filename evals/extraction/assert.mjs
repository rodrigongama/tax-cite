// promptfoo assertion: compares the extraction with the hand-written answer
// (vars.expected), field by field. Score = share of fields that are right.

export default async function assertExtraction(output, context) {
  const { scoreExtraction } = await import('../../dist/llm/extraction-score.js');

  let actual;
  try {
    actual = JSON.parse(output);
  } catch {
    return { pass: false, score: 0, reason: 'Output is not valid JSON' };
  }

  const { score, pass, failed } = scoreExtraction(actual, context.vars.expected);
  return {
    pass,
    score,
    reason: pass ? 'All fields correct' : `Wrong: ${failed.join(', ')}`,
  };
}
