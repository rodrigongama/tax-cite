import { describe, expect, it } from 'vitest';
import { parseNormRef, parseProvisions } from './legal-structure.js';

const parse = (lines: string[]) =>
  parseProvisions(lines, { shortName: 'LC 1/2026' });

describe('parseProvisions', () => {
  it('builds the hierarchy from the labels', () => {
    const { provisions } = parse([
      'Art. 1º Ficam instituídos:',
      'I - o imposto;',
      'a) sobre bens;',
      'b) sobre serviços;',
      'II - a contribuição.',
      '§ 1º O imposto é não cumulativo.',
      'I - primeiro;',
      'Parágrafo único. Vale para tudo.',
      'Art. 2º Segundo artigo.',
    ]);

    expect(provisions.map((p) => [p.key, p.parentKey, p.depth])).toEqual([
      ['art1', null, 0],
      ['art1-I', 'art1', 1],
      ['art1-I-a', 'art1-I', 2],
      ['art1-I-b', 'art1-I', 2],
      ['art1-II', 'art1', 1],
      ['art1§1', 'art1', 1],
      ['art1§1-I', 'art1§1', 2],
      ['art1§u', 'art1', 1],
      ['art2', null, 0],
    ]);
    expect(provisions.map((p) => p.position)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it('builds the label, citation and text of each provision', () => {
    const { provisions } = parse([
      'Art. 11. Considera-se local da operação:',
      '§ 9º Nas aquisições de energia.',
      'III - serviço prestado;',
    ]);
    expect(provisions[0]).toMatchObject({
      label: 'art. 11',
      citation: 'LC 1/2026, art. 11',
      text: 'Considera-se local da operação:',
    });
    expect(provisions[1]).toMatchObject({
      label: '§ 9º',
      citation: 'LC 1/2026, art. 11, § 9º',
      text: 'Nas aquisições de energia.',
    });
    expect(provisions[2].citation).toBe('LC 1/2026, art. 11, § 9º, III');
  });

  it('reads the "1o" spelling and suffixed provisions', () => {
    const { provisions } = parse([
      'Art. 5º Primeiro.',
      'Art. 5º-A. Incluído depois.',
      '§ 1o Com o antigo.',
      '§ 1º-A. Com sufixo.',
      'Art. 6º Seguinte.',
    ]);
    expect(provisions.map((p) => p.key)).toEqual([
      'art5',
      'art5-A',
      'art5-A§1',
      'art5-A§1-A',
      'art6',
    ]);
  });

  it('reads the notes: marker, status and the amending norm', () => {
    const { provisions } = parse([
      'Art. 1º Texto atual. (Redação dada pela Lei Complementar nº 227, de 2026)',
      'Art. 2º (Revogado pela Lei nº 5.421, de 25.4.1968)',
      'Art. 3º (VETADO)',
      '§ 1º Texto.',
      '(Incluído pela Lei Complementar nº 104, de 2001)',
    ]);
    expect(provisions[0]).toMatchObject({
      text: 'Texto atual.',
      status: 'vigente',
      marker: '(Redação dada pela Lei Complementar nº 227, de 2026)',
      amendedBy: { kind: 'lei_complementar', number: '227', year: 2026 },
    });
    expect(provisions[1]).toMatchObject({
      text: '',
      status: 'revogado',
      amendedBy: { kind: 'lei', number: '5421', year: 1968 },
    });
    expect(provisions[2]).toMatchObject({ text: '', status: 'vetado' });
    expect(provisions[3]).toMatchObject({
      text: 'Texto.',
      marker: '(Incluído pela Lei Complementar nº 104, de 2001)',
      amendedBy: { kind: 'lei_complementar', number: '104', year: 2001 },
    });
  });

  it('keeps a struck-through revoked article, with no text', () => {
    const { provisions } = parse([
      { text: '', struck: 'Art. 1º Primeiro.' },
      { text: 'Art. 1º Primeiro.', struck: '' },
      {
        text: '(Revogado pela Lei Complementar nº 227, de 2026)',
        struck: 'Art. 2º Texto antigo.',
      },
      { text: 'Art. 3º Terceiro.', struck: '' },
    ] as never);
    expect(provisions.map((p) => [p.key, p.status, p.text])).toEqual([
      ['art1', 'vigente', 'Primeiro.'],
      ['art2', 'revogado', ''],
      ['art3', 'vigente', 'Terceiro.'],
    ]);
  });

  it('prefers the live wording over a struck placeholder with the same key', () => {
    const { provisions } = parse([
      'Art. 1º Caput.',
      {
        text: '(Revogado pela Lei Complementar nº 227, de 2026)',
        struck: '§ 9º Antigo.',
      },
      '§ 9º (Revogado) (Redação dada pela Lei Complementar nº 227, de 2026)',
    ] as never);
    expect(provisions.map((p) => p.key)).toEqual(['art1', 'art1§9']);
    expect(provisions[1].status).toBe('revogado');
  });

  it('splits revoked articles that share one line, and ranges of them', () => {
    const { provisions } = parse([
      'Art. 1º Primeiro.',
      'Art. 2º (Revogado pela Lei nº 1, de 1967) Art. 3º (Revogado pela Lei nº 1, de 1967)',
      'Arts. 4 a 6 (Revogados pelo Decreto-lei nº 406, de 1968',
      'Art. 7º Sétimo.',
      '§ 1º Um.',
      '§§ 2º e 3º (Revogados pela Lei nº 2, de 1990)',
    ]);
    expect(provisions.map((p) => [p.key, p.status])).toEqual([
      ['art1', 'vigente'],
      ['art2', 'revogado'],
      ['art3', 'revogado'],
      ['art4', 'revogado'],
      ['art5', 'revogado'],
      ['art6', 'revogado'],
      ['art7', 'vigente'],
      ['art7§1', 'vigente'],
      ['art7§2', 'revogado'],
      ['art7§3', 'revogado'],
    ]);
  });

  it('records the divisions a provision sits in', () => {
    const { provisions } = parse([
      'LIVRO I',
      'DO IMPOSTO',
      'TÍTULO I',
      '(Incluído pela Lei Complementar nº 227, de 2026)',
      'DAS NORMAS GERAIS',
      'CAPÍTULO I',
      'Disposições Preliminares',
      'Art. 1º Primeiro.',
      'CAPÍTULO II',
      'Seção I Das Hipóteses',
      'Art. 2º Segundo.',
    ]);
    expect(provisions[0].headings).toEqual([
      'LIVRO I - DO IMPOSTO',
      'TÍTULO I - DAS NORMAS GERAIS',
      'CAPÍTULO I - Disposições Preliminares',
    ]);
    expect(provisions[1].headings).toEqual([
      'LIVRO I - DO IMPOSTO',
      'TÍTULO I - DAS NORMAS GERAIS',
      'CAPÍTULO II',
      'SEÇÃO I - Das Hipóteses',
    ]);
  });

  it('skips wording an amending law quotes for another norm', () => {
    const { provisions } = parse([
      'Art. 1º Esta Lei é a primeira.',
      'Art. 2º A Lei nº 9, de 2000, passa a vigorar com as seguintes alterações:',
      '“Art. 3º Texto de outra lei.',
      '§ 1º Parágrafo de outra lei.',
      'I - inciso de outra lei.” (NR)',
      'Art. 3º Esta Lei entra em vigor.',
      'Art. 4º Revogam-se: Art. 400 da outra lei.',
    ]);
    expect(provisions.map((p) => p.key)).toEqual([
      'art1',
      'art2',
      'art3',
      'art4',
    ]);
    expect(provisions[2].text).toBe('Esta Lei entra em vigor.');
  });

  it('skips a quoted article that has lost its opening quotation mark', () => {
    const { provisions } = parse([
      'Art. 1º Primeiro.',
      'Art. 2º Altera outra lei:',
      'Art. 493-A. Texto de outra lei, sem aspas na fonte.',
      '§ 1º Parágrafo de outra lei.',
      'Art. 3º Terceiro.',
    ]);
    expect(provisions.map((p) => p.key)).toEqual(['art1', 'art2', 'art3']);
  });

  it('stops at the signature block and at the annexes', () => {
    expect(
      parse([
        'Art. 1º Primeiro.',
        'Brasília, 13 de janeiro de 2026.',
        'Art. 2º Falso.',
      ]).provisions,
    ).toHaveLength(1);
    expect(
      parse(['Art. 1º Primeiro.', 'ANEXO I', 'I - não é inciso.']).provisions,
    ).toHaveLength(1);
  });

  it('ignores everything before the first article', () => {
    const { provisions } = parse([
      'Dispõe sobre o imposto.',
      'I - não é inciso.',
      'Art. 1º Primeiro.',
    ]);
    expect(provisions.map((p) => p.key)).toEqual(['art1']);
  });

  it('keeps a key unique when the source repeats a label', () => {
    const { provisions, warnings } = parse([
      'Art. 1º Caput:',
      'I - um;',
      'II - dois;',
      'II - dois de novo.',
    ]);
    expect(provisions.map((p) => p.key)).toEqual([
      'art1',
      'art1-I',
      'art1-II',
      'art1-II~2',
    ]);
    expect(warnings).toHaveLength(1);
  });
});

describe('parseNormRef', () => {
  it('reads the norm a note names', () => {
    expect(
      parseNormRef('(Redação dada pela Lei Complementar nº 227, de 2026)'),
    ).toEqual({ kind: 'lei_complementar', number: '227', year: 2026 });
    expect(
      parseNormRef(
        '(Revogado pelo Decreto-lei nº 406, de 31 de dezembro de 1968)',
      ),
    ).toEqual({ kind: 'decreto_lei', number: '406', year: 1968 });
    expect(
      parseNormRef('(Redação dada pela Lei nº 5.421, de 25.4.1968)'),
    ).toEqual({
      kind: 'lei',
      number: '5421',
      year: 1968,
    });
  });

  it('returns null when the note names no norm', () => {
    expect(parseNormRef('(Revogado)')).toBeNull();
    expect(parseNormRef('(VETADO)')).toBeNull();
  });
});
