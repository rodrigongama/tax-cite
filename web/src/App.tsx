import { useEffect, useRef, useState } from 'react';
import { AnswerView } from './components/AnswerView';
import { QuestionForm } from './components/QuestionForm';
import { ScopeBadges } from './components/ScopeBadges';
import { SourcePanel } from './components/SourcePanel';
import { ApiError, askQuestionStream } from './lib/api';
import type { AnswerResult, AnswerSource } from './types';

/** What is on screen while the answer is still being written. */
interface Draft {
  sources: AnswerSource[];
  text: string;
}

export function App() {
  const [text, setText] = useState('');
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Everything the search found. The result keeps only what the answer cited,
  // and the rest stays on screen instead of vanishing.
  const [read, setRead] = useState<AnswerSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function ask(question: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError(null);
    setResult(null);
    setDraft(null);
    setRead([]);
    setSelectedId(null);
    try {
      const final = await askQuestionStream(
        question,
        current.signal,
        (event) => {
          if (current.signal.aborted) return;
          if (event.type === 'sources') {
            setDraft({ sources: event.sources, text: '' });
            setRead(event.sources);
          } else if (event.type === 'delta') {
            setDraft((d) => (d ? { ...d, text: d.text + event.text } : d));
          } else if (event.type === 'reset') {
            setDraft((d) => (d ? { ...d, text: '' } : d));
          }
        },
      );
      if (current.signal.aborted) return;
      // The checked result replaces the text shown while it was written.
      setResult(final);
      setDraft(null);
    } catch (caught) {
      if (current.signal.aborted) return;
      setDraft(null);
      setError(
        caught instanceof ApiError
          ? caught.message
          : 'Algo deu errado. Tente de novo.',
      );
    } finally {
      if (controller.current === current) setLoading(false);
    }
  }

  const cited = result?.sources ?? [];
  const others = read.filter((r) => !cited.some((c) => c.id === r.id));
  const selected = [...cited, ...read].find((s) => s.id === selectedId) ?? null;

  function select(id: string) {
    setSelectedId(id);
    // On narrow screens the panel sits below the answer.
    if (window.matchMedia('(max-width: 1023px)').matches) {
      requestAnimationFrame(() =>
        panel.current?.scrollIntoView({ block: 'start' }),
      );
    }
  }

  // Start screen: one centred column. Once a question is asked, the answer
  // and the source panel share the wider grid. The tree stays the same, so
  // the form is never remounted and keeps focus.
  const idle = !loading && !draft && !result && !error;

  return (
    <div
      className={`mx-auto px-5 sm:px-8 ${
        idle ? 'max-w-3xl pt-16 pb-20 sm:pt-24' : 'max-w-6xl py-8 lg:py-12'
      }`}
    >
      <header className={idle ? 'text-center' : 'max-w-2xl'}>
        <h1
          className={`font-serif font-medium tracking-tight text-ink ${
            idle ? 'text-5xl sm:text-6xl' : 'text-3xl'
          }`}
        >
          TaxCite
        </h1>
        <p
          className={`mt-3 text-ink-soft ${
            idle ? 'mx-auto max-w-xl text-base sm:text-lg' : 'text-[0.9375rem]'
          }`}
        >
          Pesquisa sobre a reforma tributária e o Código Tributário Nacional,
          com cada resposta apoiada no dispositivo legal citado.
        </p>
        <ScopeBadges centered={idle} />
      </header>

      <div
        className={
          idle
            ? 'mt-8'
            : 'mt-8 grid gap-10 lg:grid-cols-[minmax(0,40rem)_minmax(0,1fr)] lg:gap-14'
        }
      >
        <main>
          <QuestionForm
            loading={loading}
            value={text}
            onChange={setText}
            onSubmit={ask}
            showExamples={idle}
          />

          <div className="mt-10" aria-live="polite" aria-busy={loading}>
            {draft ? (
              <AnswerView
                draft
                result={{
                  status: 'answered',
                  text: draft.text,
                  sources: draft.sources,
                  reviewNote: '',
                }}
                selectedId={selectedId}
                onSelect={select}
                onClarify={() => {}}
              />
            ) : loading ? (
              <p className="font-serif text-lg text-ink-soft">
                Buscando os dispositivos na lei…
              </p>
            ) : error ? (
              <p
                role="alert"
                className="border-l-4 border-alert pl-3 font-serif text-lg text-alert"
              >
                {error}
              </p>
            ) : result ? (
              <AnswerView
                result={result}
                otherSources={others}
                selectedId={selectedId}
                onSelect={select}
                onClarify={(norm) => {
                  const next = `${text.trim()} (${norm})`;
                  setText(next);
                  void ask(next);
                }}
              />
            ) : null}
          </div>
        </main>

        {draft || (result && (cited.length > 0 || read.length > 0)) ? (
          <aside
            ref={panel}
            aria-label="Texto da fonte"
            className="scroll-mt-4 self-start rounded-sm border border-rule bg-sheet p-5 lg:sticky lg:top-8 lg:max-h-[calc(100vh-4rem)] lg:overflow-y-auto"
          >
            <SourcePanel source={selected} />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
