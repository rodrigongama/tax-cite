import { useEffect, useRef, useState } from 'react';
import { ReportMarkdown } from './components/ReportMarkdown';
import {
  defaultDecisions,
  decideReview,
  getReview,
  isRunning,
  type PointDecision,
  type Review,
  ReviewError,
  reportUrl,
  STAGE_LABELS,
  startReview,
  STATUS_LABELS,
} from './lib/reviews';

const POLL_MS = 3000;
const EXAMPLE = '49942422000175-2-000467/2026';

const ROLES: Record<string, string> = {
  client: 'contratante',
  provider: 'contratada',
  intervening: 'interveniente',
  other: 'outra parte',
};

/** The review id lives in the address (#revisao/<id>), so a reload finds it again. */
const idFromHash = () =>
  /^#revisao\/([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1] ?? null;

export function ReviewPage() {
  const [pncpId, setPncpId] = useState('');
  const [id, setId] = useState<string | null>(idFromHash);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, PointDecision>>({});
  const [reviewer, setReviewer] = useState('');
  const [note, setNote] = useState('');
  // Bumped to read the review again (after the decision).
  const [reload, setReload] = useState(0);

  // Reads the review, and again every few seconds while it works.
  useEffect(() => {
    if (!id) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const current = await getReview(id);
        if (stop) return;
        setReview(current);
        setError(null);
        if (isRunning(current.stage)) timer = setTimeout(load, POLL_MS);
      } catch (caught) {
        if (stop) return;
        setError(
          caught instanceof ReviewError ? caught.message : 'Algo deu errado.',
        );
      }
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id, reload]);

  const draftPoints = review?.draft?.points;
  useEffect(() => {
    if (draftPoints) setDecisions(defaultDecisions(draftPoints));
  }, [draftPoints]);

  // Another review's address (a link, back and forward) opens that review.
  const currentId = useRef(id);
  currentId.current = id;
  useEffect(() => {
    const onHash = () => {
      const next = idFromHash();
      if (next === currentId.current) return;
      setReview(null);
      setError(null);
      setId(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // The finished report: its Markdown, or formatted.
  const [formatted, setFormatted] = useState(false);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (!pncpId.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const started = await startReview(pncpId.trim());
      window.location.hash = `revisao/${started.id}`;
      setReview(started);
      setId(started.id);
    } catch (caught) {
      setError(
        caught instanceof ReviewError ? caught.message : 'Algo deu errado.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function decide(event: React.FormEvent) {
    event.preventDefault();
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      await decideReview(id, reviewer.trim(), decisions, note);
      // Reads it again until the report is written.
      setReload((n) => n + 1);
    } catch (caught) {
      setError(
        caught instanceof ReviewError ? caught.message : 'Algo deu errado.',
      );
    } finally {
      setBusy(false);
    }
  }

  function restart() {
    window.location.hash = 'revisao';
    setId(null);
    setReview(null);
    setError(null);
  }

  const set = (pointId: string, change: Partial<PointDecision>) =>
    setDecisions((d) => ({ ...d, [pointId]: { ...d[pointId], ...change } }));

  return (
    <div className="mx-auto max-w-3xl px-5 pt-8 pb-20 sm:px-8 lg:pt-12">
      <header className="text-center">
        <h1 className="font-serif text-3xl font-medium tracking-tight text-ink">
          Revisão de contrato
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-[0.9375rem] text-ink-soft">
          O TaxCite lê um contrato público do PNCP, responde cada ponto
          tributário com a lei e espera a sua revisão antes de escrever o
          relatório.
        </p>
      </header>

      {!id ? (
        <form
          onSubmit={start}
          className="mt-10 flex flex-col gap-3 sm:flex-row"
        >
          <label className="sr-only" htmlFor="pncp">
            Número de controle do contrato no PNCP
          </label>
          <input
            id="pncp"
            value={pncpId}
            onChange={(e) => setPncpId(e.target.value)}
            placeholder={EXAMPLE}
            className="flex-1 rounded-md border border-rule-strong bg-sheet px-3 py-2 text-ink"
          />
          <button
            type="submit"
            disabled={busy || !pncpId.trim()}
            className="rounded-md bg-action px-4 py-2 font-medium text-white hover:bg-action-hover disabled:opacity-50"
          >
            Revisar
          </button>
        </form>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-6 border-l-4 border-alert pl-3 text-alert"
        >
          {error}
        </p>
      ) : null}

      {review ? (
        <section className="mt-8" aria-live="polite">
          <p className="text-sm font-semibold tracking-wider text-ink-faint uppercase">
            {STAGE_LABELS[review.stage]}
            {isRunning(review.stage) ? '…' : ''}
          </p>
          <p className="mt-1 text-xs text-ink-faint">
            {review.spent.calls} chamadas ao modelo, US${' '}
            {review.spent.cost.toFixed(4)}
          </p>

          {review.stage === 'failed' ? (
            <p className="mt-4 text-alert">{review.error}</p>
          ) : null}
          {review.stage === 'expired' ? (
            <p className="mt-4 text-ink-soft">
              Ninguém revisou o rascunho no prazo. Comece uma nova revisão.
            </p>
          ) : null}

          {review.draft ? (
            <div className="mt-6">
              <h2 className="font-serif text-xl text-ink">
                {review.draft.contract.number
                  ? `Contrato ${review.draft.contract.number}`
                  : 'Contrato'}
              </h2>
              <p className="mt-1 text-ink-soft">
                {review.draft.contract.subject}
              </p>
              <ul className="mt-2 text-sm text-ink-soft">
                {review.draft.contract.parties.map((p) => (
                  <li key={p.name}>
                    {p.name}
                    {p.role ? ` (${ROLES[p.role] ?? p.role})` : ''}
                  </li>
                ))}
              </ul>
              {review.draft.warnings.length > 0 ? (
                <div className="mt-4 rounded-md border border-rule bg-sheet p-3 text-sm">
                  <p className="font-medium text-ink">Confira no contrato:</p>
                  <ul className="mt-1 list-disc pl-5 text-ink-soft">
                    {review.draft.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {review.draft.limitReached ? (
                <p className="mt-4 text-sm text-alert">
                  A revisão atingiu o limite de{' '}
                  {review.draft.limitReached === 'cost' ? 'custo' : 'chamadas'}{' '}
                  e não respondeu todos os pontos.
                </p>
              ) : null}
              {review.draft.points.length === 0 ? (
                <p className="mt-6 text-ink-soft">
                  O contrato não tem cláusulas tributárias que o TaxCite saiba
                  revisar.
                </p>
              ) : null}
            </div>
          ) : null}

          {review.stage === 'awaiting_review' && review.draft ? (
            <form onSubmit={decide} className="mt-6 space-y-6">
              {review.draft.points.map((p) => {
                const d = decisions[p.id];
                if (!d) return null;
                return (
                  <fieldset
                    key={p.id}
                    className="rounded-md border border-rule bg-sheet p-4"
                  >
                    <legend className="px-1 text-sm font-medium text-ink">
                      {p.basis}
                    </legend>
                    <p className="text-xs text-ink-faint uppercase">
                      {STATUS_LABELS[p.status]}
                    </p>
                    {p.question ? (
                      <p className="mt-2 text-sm text-ink-soft italic">
                        {p.question}
                      </p>
                    ) : null}
                    <p className="mt-2 whitespace-pre-line text-ink">
                      {p.text}
                    </p>
                    {p.provisions.length > 0 ? (
                      <p className="mt-2 text-sm text-link">
                        {p.provisions.join('; ')}
                      </p>
                    ) : null}
                    <div className="mt-3 flex gap-4 text-sm">
                      {(['approve', 'edit', 'discard'] as const).map(
                        (choice) => (
                          <label
                            key={choice}
                            className="flex items-center gap-1"
                          >
                            <input
                              type="radio"
                              name={`decision-${p.id}`}
                              checked={d.decision === choice}
                              onChange={() => set(p.id, { decision: choice })}
                            />
                            {choice === 'approve'
                              ? 'Aprovar'
                              : choice === 'edit'
                                ? 'Corrigir'
                                : 'Descartar'}
                          </label>
                        ),
                      )}
                    </div>
                    {d.decision === 'edit' ? (
                      <textarea
                        aria-label="Texto corrigido"
                        value={d.text}
                        onChange={(e) => set(p.id, { text: e.target.value })}
                        rows={4}
                        className="mt-2 w-full rounded-md border border-rule-strong p-2 text-sm"
                      />
                    ) : null}
                  </fieldset>
                );
              })}
              <label className="block text-sm text-ink">
                Seu nome (vai no relatório)
                <input
                  required
                  minLength={2}
                  value={reviewer}
                  onChange={(e) => setReviewer(e.target.value)}
                  className="mt-1 w-full rounded-md border border-rule-strong bg-sheet px-3 py-2"
                />
              </label>
              <label className="block text-sm text-ink">
                Observação (opcional)
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  className="mt-1 w-full rounded-md border border-rule-strong bg-sheet p-2"
                />
              </label>
              <button
                type="submit"
                disabled={busy || reviewer.trim().length < 2}
                className="rounded-md bg-action px-4 py-2 font-medium text-white hover:bg-action-hover disabled:opacity-50"
              >
                Concluir a revisão
              </button>
            </form>
          ) : null}

          {review.report ? (
            <div className="mt-8">
              <h2 className="font-serif text-xl text-ink">Relatório</h2>
              <p className="mt-1 text-sm text-ink-soft">
                Revisado por {review.report.reviewer}.{' '}
                {review.report.points.length} ponto(s) mantido(s),{' '}
                {review.report.discarded} descartado(s).
              </p>
              <label className="mt-4 flex w-fit items-center gap-2 text-sm text-ink-soft">
                <input
                  type="checkbox"
                  role="switch"
                  checked={formatted}
                  onChange={(e) => setFormatted(e.target.checked)}
                />
                Visualizar preview
              </label>
              {formatted ? (
                <div className="mt-3 rounded-md border border-rule bg-sheet p-5">
                  <ReportMarkdown markdown={review.report.markdown} />
                </div>
              ) : (
                <pre className="mt-3 overflow-x-auto rounded-md border border-rule bg-sheet p-4 text-sm whitespace-pre-wrap text-ink">
                  {review.report.markdown}
                </pre>
              )}
              <a
                href={reportUrl(review.id)}
                download="revisao.md"
                className="mt-3 inline-block text-link underline"
              >
                Baixar em Markdown
              </a>
            </div>
          ) : null}

          {!isRunning(review.stage) && review.stage !== 'awaiting_review' ? (
            <button
              type="button"
              onClick={restart}
              className="mt-8 text-sm text-link underline"
            >
              Revisar outro contrato
            </button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
