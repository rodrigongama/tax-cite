/** The norms in the corpus (data/sources.json): what the answers can rest on. */
const NORMS = [
  {
    short: 'LC 214/2025',
    full: 'Lei Complementar nº 214, de 16 de janeiro de 2025',
  },
  {
    short: 'LC 227/2026',
    full: 'Lei Complementar nº 227, de 13 de janeiro de 2026',
  },
  {
    short: 'CTN',
    full: 'Lei nº 5.172, de 25 de outubro de 1966 (Código Tributário Nacional)',
  },
];

export function ScopeBadges({ centered = false }: { centered?: boolean }) {
  return (
    <div
      className={`mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 ${
        centered ? 'justify-center' : ''
      }`}
    >
      <span
        id="scope-label"
        className="text-[0.6875rem] font-semibold tracking-wider text-ink-faint uppercase"
      >
        Base legal consultada
      </span>
      <ul aria-labelledby="scope-label" className="flex flex-wrap gap-1.5">
        {NORMS.map((norm) => (
          <li key={norm.short}>
            <abbr
              title={norm.full}
              className="inline-flex items-center rounded-md border border-rule bg-sheet px-2 py-0.5 text-xs font-medium text-ink-soft no-underline"
            >
              {norm.short}
            </abbr>
          </li>
        ))}
      </ul>
    </div>
  );
}
