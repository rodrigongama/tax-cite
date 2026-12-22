import { describe, expect, it } from 'vitest';
import { SseParser } from './sse';

describe('SseParser', () => {
  it('returns the events of whole frames', () => {
    const parser = new SseParser<{ n: number }>();
    expect(parser.push('data: {"n":1}\n\ndata: {"n":2}\n\n')).toEqual([
      { n: 1 },
      { n: 2 },
    ]);
  });

  it('waits for the rest of a frame cut in the middle', () => {
    const parser = new SseParser<{ text: string }>();
    expect(parser.push('data: {"text":"ação ')).toEqual([]);
    expect(parser.push('tributária"}\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ text: 'ação tributária' }]);
  });

  it('handles a separator split between chunks and CRLF line ends', () => {
    const parser = new SseParser<{ n: number }>();
    expect(parser.push('data: {"n":1}\r\n')).toEqual([]);
    expect(parser.push('\r\ndata: {"n":2}\r\n\r\n')).toEqual([
      { n: 1 },
      { n: 2 },
    ]);
  });

  it('ignores comments and frames without data', () => {
    const parser = new SseParser<{ n: number }>();
    expect(
      parser.push(': keep-alive\n\nevent: x\n\ndata: {"n":3}\n\n'),
    ).toEqual([{ n: 3 }]);
  });
});
