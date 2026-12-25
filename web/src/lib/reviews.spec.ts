import { describe, expect, it } from 'vitest';
import { defaultDecisions, isRunning, type ReviewPoint } from './reviews';

const point = (id: string, status: ReviewPoint['status']): ReviewPoint => ({
  id,
  topic: 'tax_reform',
  basis: 'Cláusula 9',
  question: 'Pergunta?',
  status,
  text: `Texto ${id}`,
  provisions: [],
  sources: [],
});

describe('review helpers', () => {
  it('starts answered points approved and the others discarded', () => {
    expect(
      defaultDecisions([point('a', 'answered'), point('b', 'out_of_scope')]),
    ).toEqual({
      a: { decision: 'approve', text: 'Texto a' },
      b: { decision: 'discard', text: 'Texto b' },
    });
  });

  it('keeps reading the review only while it works', () => {
    expect(isRunning('answering')).toBe(true);
    expect(isRunning('finishing')).toBe(true);
    expect(isRunning('awaiting_review')).toBe(false);
    expect(isRunning('done')).toBe(false);
  });
});
