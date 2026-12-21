import { describe, expect, it } from 'vitest';
import { extractCitations, onlyCitation } from './citations.js';

const keys = (q: string) =>
  extractCitations(q).map((c) => `${c.norm ?? '?'}:${c.key}`);

describe('extractCitations', () => {
  it('reads an article and the law after it', () => {
    expect(keys('O que diz o art. 173 do CTN?')).toEqual(['CTN:art173']);
    expect(keys('artigo 4º da Lei Complementar nº 214/2025')).toEqual([
      'LC 214/2025:art4',
    ]);
    expect(keys('art. 67 da LC 227')).toEqual(['LC 227/2026:art67']);
    expect(keys('art. 3º do Código Tributário Nacional')).toEqual(['CTN:art3']);
  });

  it('reads paragraphs and items', () => {
    expect(keys('art. 11, § 9º, da LC 214')).toEqual(['LC 214/2025:art11§9']);
    expect(keys('art. 138, parágrafo único, do CTN')).toEqual(['CTN:art138§u']);
    expect(keys('art. 135, inciso III, do CTN')).toEqual(['CTN:art135-III']);
    expect(keys('art. 135, III, do CTN')).toEqual(['CTN:art135-III']);
    expect(keys('art. 26, caput, inciso I, da LC 214/2025')).toEqual([
      'LC 214/2025:art26-I',
    ]);
    expect(keys('art. 26, § 10, IV da LC 214')).toEqual([
      'LC 214/2025:art26§10-IV',
    ]);
  });

  it('reads lettered articles and lists', () => {
    expect(keys('art. 155-A do CTN')).toEqual(['CTN:art155-A']);
    expect(keys('arts. 173 e 174 do CTN')).toEqual([
      'CTN:art173',
      'CTN:art174',
    ]);
    expect(keys('artigos 52, 55 e 58 do CTN')).toEqual([
      'CTN:art52',
      'CTN:art55',
      'CTN:art58',
    ]);
  });

  it('reads more articles after a paragraph or item', () => {
    expect(keys('Arts. 11, § 9º, e 12 da LC 214')).toEqual([
      'LC 214/2025:art11§9',
      'LC 214/2025:art12',
    ]);
    expect(keys('arts. 11, § 9º, e 12, § 1º, da LC 214')).toEqual([
      'LC 214/2025:art11§9',
      'LC 214/2025:art12§1',
    ]);
    expect(keys('arts. 135, III, e 136 do CTN')).toEqual([
      'CTN:art135-III',
      'CTN:art136',
    ]);
    expect(keys('art. 11, § 9º, e art. 12 da LC 214')).toEqual([
      'LC 214/2025:art11§9',
      'LC 214/2025:art12',
    ]);
    // A number that is not an article stays out.
    expect(keys('art. 11, § 9º, e 30 dias da LC 214')).toEqual([
      'LC 214/2025:art11§9',
    ]);
  });

  it('gives each citation its own law, and uses the only law named as default', () => {
    expect(keys('o art. 173 do CTN e o art. 11 da LC 214')).toEqual([
      'CTN:art173',
      'LC 214/2025:art11',
    ]);
    expect(keys('No CTN, o art. 173 trata de decadência')).toEqual([
      'CTN:art173',
    ]);
    expect(
      keys('Pela LC 214, como o art. 26 trata o nanoempreendedor?'),
    ).toEqual(['LC 214/2025:art26']);
  });

  it('leaves the law unknown when the question does not say', () => {
    expect(keys('O que diz o art. 173?')).toEqual(['?:art173']);
  });

  it('finds nothing in questions that cite no provision', () => {
    expect(keys('Qual é o prazo para a Fazenda constituir o crédito?')).toEqual(
      [],
    );
    expect(keys('O IBS incide sobre a arte digital?')).toEqual([]);
    expect(keys('Recebi uma autuação. Quantos dias tenho?')).toEqual([]);
  });
});

describe('onlyCitation', () => {
  it('tells a bare citation from a question with content', () => {
    const bare = 'O que diz o art. 173?';
    const full =
      'Pelo art. 173, em quanto tempo se extingue o direito da Fazenda?';
    expect(onlyCitation(bare, extractCitations(bare))).toBe(true);
    expect(onlyCitation(full, extractCitations(full))).toBe(false);
  });
});
