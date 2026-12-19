import { describe, expect, it } from 'vitest';
import { decodeSource, htmlToParagraphs } from './source-text.js';

describe('decodeSource', () => {
  it('reads windows-1252, not UTF-8', () => {
    // "Redação" with the bytes the Planalto files use for ç and ã.
    const bytes = Uint8Array.from([0x52, 0x65, 0x64, 0x61, 0xe7, 0xe3, 0x6f]);
    expect(decodeSource(bytes)).toBe('Redação');
  });
});

describe('htmlToParagraphs', () => {
  it('collapses whitespace and non-breaking spaces', () => {
    const html = '<p>Art.&nbsp;1º \n  Fica   instituído.</p><p> </p>';
    expect(htmlToParagraphs(html)).toEqual([
      { text: 'Art. 1º Fica instituído.', struck: '' },
    ]);
  });

  it('keeps struck-through text apart from the live text', () => {
    const html = `
      <p><span style="text-decoration:line-through">§ 4º Texto antigo.</span></p>
      <p>§ 4º Texto novo. <a href="x">(Redação dada pela Lei nº 1, de 2026)</a></p>
      <p>Art. 5º <strike>velho</strike> novo.</p>`;
    expect(htmlToParagraphs(html)).toEqual([
      { text: '', struck: '§ 4º Texto antigo.' },
      {
        text: '§ 4º Texto novo. (Redação dada pela Lei nº 1, de 2026)',
        struck: '',
      },
      { text: 'Art. 5º novo.', struck: 'velho' },
    ]);
  });

  it('leaves a revoked provision with only its note as live text', () => {
    const html = `<p><span style="text-decoration:line-through">Art. 217. Texto.</span>
      <a href="x">(Revogado pela Lei Complementar nº 227, de 2026)</a></p>`;
    expect(htmlToParagraphs(html)).toEqual([
      {
        text: '(Revogado pela Lei Complementar nº 227, de 2026)',
        struck: 'Art. 217. Texto.',
      },
    ]);
  });

  it('ignores scripts, styles and tables', () => {
    const html = `
      <head><style>p { color: red }</style></head>
      <p>Art. 1º Texto.</p>
      <table><tr><td><p>Fator 0,4</p></td></tr></table>
      <script>var f5 = 'Art. 2º falso';</script>`;
    expect(htmlToParagraphs(html)).toEqual([
      { text: 'Art. 1º Texto.', struck: '' },
    ]);
  });
});
