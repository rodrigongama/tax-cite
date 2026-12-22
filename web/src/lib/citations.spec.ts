import { describe, expect, it } from 'vitest';
import { splitCitations } from './citations';

describe('splitCitations', () => {
  it('returns plain text as one part', () => {
    expect(splitCitations('Sem fontes.')).toEqual([
      { kind: 'text', value: 'Sem fontes.' },
    ]);
  });

  it('separates a marker from the text around it', () => {
    expect(splitCitations('Vale o destino [S1], sempre.')).toEqual([
      { kind: 'text', value: 'Vale o destino ' },
      { kind: 'cite', ids: ['S1'] },
      { kind: 'text', value: ', sempre.' },
    ]);
  });

  it('reads several ids in one marker and markers in a row', () => {
    expect(splitCitations('A [S1, S2][S3]')).toEqual([
      { kind: 'text', value: 'A ' },
      { kind: 'cite', ids: ['S1', 'S2'] },
      { kind: 'cite', ids: ['S3'] },
    ]);
  });

  it('leaves other brackets alone', () => {
    expect(splitCitations('art. 11 [vetado]')).toEqual([
      { kind: 'text', value: 'art. 11 [vetado]' },
    ]);
  });
});
