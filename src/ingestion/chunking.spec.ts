import { describe, expect, it } from 'vitest';
import { chunkProvisions } from './chunking.js';
import { parseProvisions } from './legal-structure.js';

const chunk = (lines: string[], maxArticleChars?: number) =>
  chunkProvisions(
    parseProvisions(lines, { shortName: 'LC 1/2026' }).provisions,
    maxArticleChars === undefined ? undefined : { maxArticleChars },
  );

describe('chunkProvisions', () => {
  it('makes one chunk of a short article, with its paragraphs and items', () => {
    const chunks = chunk([
      'LIVRO I',
      'DO IMPOSTO',
      'CAPÍTULO II',
      'Do Local',
      'Art. 11. Considera-se local da operação com:',
      'I - bem móvel, o local da entrega;',
      'II - bem imóvel, o local do imóvel.',
      '§ 1º Vale para todos.',
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].provisionKey).toBe('art11');
    expect(chunks[0].metadata.wholeArticle).toBe(true);
    expect(chunks[0].content).toBe(
      [
        'LC 1/2026 | LIVRO I - DO IMPOSTO | CAPÍTULO II - Do Local',
        'Art. 11. Considera-se local da operação com:',
        'I - bem móvel, o local da entrega;',
        'II - bem imóvel, o local do imóvel.',
        '§ 1º Vale para todos.',
      ].join('\n'),
    );
  });

  it('splits a long article by provision, each with the text above it', () => {
    const chunks = chunk(
      [
        'Art. 5º Caput do artigo:',
        'I - primeiro inciso:',
        'a) primeira alínea;',
        '§ 1º Um parágrafo.',
      ],
      10,
    );
    expect(chunks.map((c) => c.provisionKey)).toEqual([
      'art5',
      'art5-I',
      'art5-I-a',
      'art5§1',
    ]);
    expect(chunks[2].content).toBe(
      [
        'LC 1/2026',
        'Art. 5º Caput do artigo:',
        'I - primeiro inciso:',
        'a) primeira alínea;',
      ].join('\n'),
    );
    // A paragraph carries the caput, not the items of a sibling.
    expect(chunks[3].content).toBe(
      ['LC 1/2026', 'Art. 5º Caput do artigo:', '§ 1º Um parágrafo.'].join(
        '\n',
      ),
    );
    expect(chunks.every((c) => !c.metadata.wholeArticle)).toBe(true);
  });

  it('leaves out revoked and vetoed provisions', () => {
    const chunks = chunk([
      'Art. 1º Texto.',
      'I - mantido;',
      'II - (Revogado pela Lei nº 1, de 2000)',
      'Art. 2º (VETADO)',
      'Art. 3º (Revogado pela Lei nº 1, de 2000)',
      'Art. 4º Outro.',
    ]);
    expect(chunks.map((c) => c.provisionKey)).toEqual(['art1', 'art4']);
    expect(chunks[0].content).not.toContain('II -');
  });

  it('keeps the citation and an estimate of tokens', () => {
    const [c] = chunk(['Art. 1º Texto curto.']);
    expect(c.metadata).toMatchObject({
      norm: 'LC 1/2026',
      citation: 'LC 1/2026, art. 1º',
      kind: 'artigo',
    });
    expect(c.tokenCount).toBe(Math.ceil(c.content.length / 4));
    expect(c.ordinal).toBe(0);
  });
});
