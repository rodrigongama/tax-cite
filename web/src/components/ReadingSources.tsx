import { useEffect, useState } from 'react';
import type { AnswerSource } from '../types';

const STEP_MS = 800;

/**
 * Shown while the model works: "Lendo CTN, art. 185-A…", one source at a time,
 * cycling through the ones found. It only gives the wait some life: the model
 * reads them all together, so the order is not real progress.
 */
export function ReadingSources({ sources }: { sources: AnswerSource[] }) {
  const [index, setIndex] = useState(0);
  const cycle =
    sources.length > 1 &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (!cycle) return;
    const timer = setInterval(
      () => setIndex((i) => (i + 1) % sources.length),
      STEP_MS,
    );
    return () => clearInterval(timer);
  }, [cycle, sources.length]);

  if (sources.length === 0) return null;
  const label = cycle
    ? `Lendo ${sources[index % sources.length].citation}…`
    : sources.length === 1
      ? `Lendo ${sources[0].citation}…`
      : `Lendo ${sources.length} fontes…`;

  return (
    <p className="text-ink-soft">
      {/* Screen readers get one stable message, not a new one every step. */}
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">Lendo as fontes e escrevendo a resposta.</span>
    </p>
  );
}
