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
  // The question being answered. The box is cleared on submit, so the answer
  // keeps its own copy to show above it and to build a clarified question.
  const [asked, setAsked] = useState('');
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Everything the search found. The result keeps only what the answer cited,
  // and the rest stays on screen instead of vanishing.
  const [read, setRead] = useState<AnswerSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  // The source panel closes with Escape, like any other overlay.
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  async function ask(question: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setAsked(question);
    setText('');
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
      // Give the question back so it can be sent again without retyping.
      setText((t) => (t.trim() ? t : question));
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
    requestAnimationFrame(() => closeButton.current?.focus());
  }

  // One centred column on every screen, so asking a question never moves the
  // page sideways. The header only shrinks; the source text opens in a panel
  // over the right side. The form is never remounted and keeps focus.
  const idle = !loading && !draft && !result && !error;
  const open = selected !== null;

  return (
    <div
      className={`mx-auto max-w-3xl px-5 transition-[padding] duration-300 sm:px-8 ${
        idle ? 'pt-16 pb-20 sm:pt-24' : 'pt-8 pb-20 lg:pt-12'
      }`}
    >
      <header className="text-center">
        <h1
          className={`font-serif font-medium tracking-tight text-ink transition-[font-size] duration-300 ${
            idle ? 'text-5xl sm:text-6xl' : 'text-3xl'
          }`}
        >
          TaxCite
        </h1>
        <p
          className={`mx-auto mt-3 max-w-xl text-ink-soft ${
            idle ? 'text-base sm:text-lg' : 'text-[0.9375rem]'
          }`}
        >
          Pesquisa sobre a reforma tributária e o Código Tributário Nacional,
          com cada resposta apoiada no dispositivo legal citado.
        </p>
        <ScopeBadges centered />
      </header>

      <div className="mt-8">
        <main>
          <QuestionForm
            loading={loading}
            value={text}
            onChange={setText}
            onSubmit={ask}
            showExamples={idle}
          />

          {!idle && asked ? (
            <p className="mt-8 border-l-2 border-rule-strong pl-3 text-[0.9375rem] leading-snug text-ink-soft">
              <span className="sr-only">Pergunta: </span>
              {asked}
            </p>
          ) : null}

          <div
            className={!idle && asked ? 'mt-6' : 'mt-10'}
            aria-live="polite"
            aria-busy={loading}
          >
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
                  void ask(`${asked} (${norm})`);
                }}
              />
            ) : null}
          </div>
        </main>

      </div>

      <aside
        aria-label="Texto da fonte"
        aria-hidden={!open}
        inert={!open}
        className={`fixed inset-y-0 right-0 z-20 flex w-full flex-col border-l border-rule bg-sheet transition-[translate,box-shadow] duration-300 ease-out sm:w-[26rem] ${
          open
            ? 'translate-x-0 shadow-[-12px_0_32px_-16px_rgba(15,23,42,0.18)]'
            : 'translate-x-full shadow-none'
        }`}
      >
        <div className="flex items-center justify-between border-b border-rule px-5 py-3">
          <span className="text-xs font-semibold tracking-wider text-ink-faint uppercase">
            Texto da lei
          </span>
          <button
            ref={closeButton}
            type="button"
            onClick={() => setSelectedId(null)}
            aria-label="Fechar o texto da fonte"
            className="rounded-md p-1.5 text-ink-faint hover:bg-paper hover:text-ink"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          {selected ? <SourcePanel source={selected} /> : null}
        </div>
      </aside>
    </div>
  );
}
