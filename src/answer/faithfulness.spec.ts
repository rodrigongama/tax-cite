import { describe, expect, it } from 'vitest';
import {
  buildFaithfulnessPrompt,
  faithfulnessCases,
  faithfulnessSchema,
  scoreFaithfulness,
} from './faithfulness.js';

const source = {
  id: 'S1',
  citation: 'LC 214/2025, art. 26',
  content:
    'Art. 26. Não são contribuintes do IBS e da CBS: [...] IV - nanoempreendedor',
};

describe('scoreFaithfulness', () => {
  it('scores the share of supported claims and fails on any other', () => {
    const judged = faithfulnessSchema.parse({
      claims: [
        {
          claim: 'O nanoempreendedor não é contribuinte.',
          verdict: 'supported',
          sources: ['S1'],
          evidence: 'IV - nanoempreendedor',
        },
        {
          claim: 'O limite é de R$ 40 mil.',
          verdict: 'unsupported',
          sources: [],
          evidence: '',
        },
        {
          claim: 'Está no § 1º, IV.',
          verdict: 'contradicted',
          sources: ['S1'],
          evidence: 'IV - nanoempreendedor',
        },
        {
          claim: 'Vale para motoristas.',
          verdict: 'supported',
          sources: ['S1'],
          evidence: 'motorista',
        },
      ],
    });
    expect(scoreFaithfulness(judged)).toEqual({
      score: 0.5,
      pass: false,
      claims: 4,
      unsupported: ['O limite é de R$ 40 mil.'],
      contradicted: ['Está no § 1º, IV.'],
    });
  });

  it('passes an answer whose claims are all supported, or that makes none', () => {
    expect(scoreFaithfulness({ claims: [] })).toMatchObject({
      score: 1,
      pass: true,
    });
  });
});

describe('faithfulnessCases', () => {
  it('turns the answered runs of a log into cases with their source texts', () => {
    const answered = {
      status: 'answered',
      text: 'Não é contribuinte [S1].',
      sources: [
        {
          ...source,
          norm: 'LC 214/2025',
          provisionKey: 'art26',
          cited: false,
          wholeArticle: true,
        },
      ],
      citations: [],
    };
    const cases = faithfulnessCases({
      runs: [
        {
          case: {
            id: 'q003',
            style: 'termo_exato',
            question: 'O que é nanoempreendedor?',
          },
          result: answered as never,
        },
        {
          case: { id: 'n01', style: 'negativa', question: 'Fora do corpus' },
          result: { ...answered, status: 'refused', sources: [] } as never,
        },
        {
          case: { id: 'q004', style: 'citacao', question: 'Erro' },
          result: null,
        },
      ],
    });
    expect(cases).toEqual([
      {
        description: 'q003',
        vars: {
          id: 'q003',
          style: 'termo_exato',
          question: 'O que é nanoempreendedor?',
          answer: 'Não é contribuinte [S1].',
          sources: [source],
        },
      },
    ]);
  });
});

describe('buildFaithfulnessPrompt', () => {
  it('gives the judge the question, the source texts and the answer', () => {
    const prompt = buildFaithfulnessPrompt(
      'O que é nanoempreendedor?',
      'Não é contribuinte [S1].',
      [source],
    );
    expect(prompt).toContain('Pergunta: O que é nanoempreendedor?');
    expect(prompt).toContain(
      '[S1] LC 214/2025, art. 26\nArt. 26. Não são contribuintes',
    );
    expect(prompt.trim().endsWith('Não é contribuinte [S1].')).toBe(true);
    expect(prompt).toContain('SOMENTE o texto das fontes');
    // Applying the source's rule to the facts in the question is not an invention.
    expect(prompt).toContain('fatos que a pergunta narra é supported');
  });
});
