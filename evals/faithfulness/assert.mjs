// promptfoo assertion: score = share of the answer's claims that the judge
// found in the sources. Fails when any claim is unsupported or contradicted.

export default async function assertFaithfulness(output) {
  const { faithfulnessSchema, scoreFaithfulness } =
    await import('../../dist/answer/faithfulness.js');
  let judgement;
  try {
    judgement = faithfulnessSchema.parse(JSON.parse(output));
  } catch {
    return {
      pass: false,
      score: 0,
      reason: 'The judge output is not valid JSON',
    };
  }
  const s = scoreFaithfulness(judgement);
  const problems = [
    ...s.contradicted.map((c) => `contradicted: ${c}`),
    ...s.unsupported.map((c) => `unsupported: ${c}`),
  ];
  return {
    pass: s.pass,
    score: s.score,
    reason: s.pass
      ? `All ${s.claims} claims backed by the sources`
      : `${s.claims - problems.length} of ${s.claims} claims backed. ${problems.join(' | ')}`,
  };
}
