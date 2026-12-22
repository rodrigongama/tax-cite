import { useLayoutEffect, useRef, useState } from 'react';
import { MAX_QUESTION_LENGTH } from '../lib/api';

/** Each label names the subject and the norm that answers it (see evals/retrieval). */
const EXAMPLES = [
  {
    label: ['ITCMD', 'LC 227/2026'],
    question:
      'Quem é contribuinte do ITCMD na transmissão causa mortis e na transmissão por doação?',
  },
  {
    label: ['IBS / CBS', 'LC 214/2025'],
    question: 'O que é "nanoempreendedor" para fins de IBS e CBS?',
  },
  {
    label: ['CTN', 'Art. 185-A'],
    question:
      'O art. 185-A permite ao juiz tornar indisponíveis os bens do devedor tributário. Essa indisponibilidade pode ultrapassar o valor da dívida?',
  },
];

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const formatCount = (n: number) => n.toLocaleString('pt-BR');

interface Props {
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (question: string) => void;
  /** The example cards: shown on the start screen, hidden beside an answer. */
  showExamples?: boolean;
}

export function QuestionForm({
  loading,
  value,
  onChange,
  onSubmit,
  showExamples = true,
}: Props) {
  const [touched, setTouched] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const question = value.trim();
  const tooLong = value.length > MAX_QUESTION_LENGTH;
  const empty = question.length === 0;
  const canSubmit = !empty && !tooLong && !loading;

  // Grow with the text; CSS caps the height and scrolls past it.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  function submit() {
    // The box is cleared once a question is sent, which is not an error.
    setTouched(!canSubmit);
    if (canSubmit) onSubmit(question);
  }

  const error = tooLong
    ? `A pergunta passou do limite. Reduza em ${formatCount(value.length - MAX_QUESTION_LENGTH)} caracteres.`
    : touched && empty
      ? 'Escreva uma pergunta para continuar.'
      : null;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor="question" className="sr-only">
        Qual é a sua pergunta?
      </label>

      <div
        className={`rounded-xl border bg-sheet shadow-[0_1px_2px_rgba(15,23,42,0.04),0_8px_24px_-12px_rgba(15,23,42,0.10)] transition-[border-color,box-shadow] duration-150 focus-within:shadow-[0_1px_2px_rgba(15,23,42,0.05),0_12px_32px_-12px_rgba(15,23,42,0.16)] ${
          tooLong
            ? 'border-alert/60 focus-within:ring-4 focus-within:ring-alert/10'
            : 'border-rule focus-within:border-link/50 focus-within:ring-4 focus-within:ring-link/10'
        }`}
      >
        <textarea
          ref={textarea}
          id="question"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={3}
          aria-describedby="question-count question-scope"
          aria-errormessage={error ? 'question-error' : undefined}
          aria-invalid={tooLong}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          placeholder="Escreva como perguntaria a um colega. Pode citar o artigo e a lei."
          className="block max-h-[50vh] min-h-[6.5rem] w-full resize-none overflow-y-auto rounded-t-xl bg-transparent px-5 pt-4 pb-2 text-base leading-relaxed text-ink outline-none focus-visible:outline-none placeholder:text-ink-faint sm:text-[1.0625rem]"
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />

        <div className="flex items-center justify-between gap-3 px-3 pt-1 pb-3 pl-5">
          <p
            id="question-count"
            className={`text-xs tabular-nums ${tooLong ? 'font-medium text-alert' : 'text-ink-faint'}`}
          >
            <span className="sr-only">Caracteres usados: </span>
            {formatCount(value.length)} / {formatCount(MAX_QUESTION_LENGTH)}
          </p>

          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="hidden items-center gap-1 text-xs text-ink-faint sm:flex"
            >
              <kbd className="rounded border border-rule bg-paper px-1.5 py-0.5 font-sans text-[0.6875rem] leading-none">
                {IS_MAC ? '⌘' : 'Ctrl'}
              </kbd>
              <span>+</span>
              <kbd className="rounded border border-rule bg-paper px-1.5 py-0.5 font-sans text-[0.6875rem] leading-none">
                Enter
              </kbd>
            </span>

            <button
              type="submit"
              disabled={!canSubmit}
              aria-busy={loading}
              className={`inline-flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors duration-150 ${
                loading
                  ? 'cursor-wait bg-action text-sheet/90'
                  : canSubmit
                    ? 'bg-action text-sheet shadow-sm hover:bg-action-hover active:translate-y-px'
                    : 'cursor-not-allowed bg-rule text-ink-faint'
              }`}
            >
              {loading ? (
                <>
                  <Spinner />
                  Buscando na lei…
                </>
              ) : (
                <>
                  Perguntar
                  <ArrowUpIcon />
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {error ? (
        <p
          id="question-error"
          role="alert"
          className="mt-2 px-1 text-sm text-alert"
        >
          {error}
        </p>
      ) : null}

      <p
        id="question-scope"
        className="mt-3 flex items-start gap-2 px-1 text-[0.8125rem] leading-snug text-ink-soft"
      >
        <ShieldIcon />
        <span>
          Respostas estritamente fundamentadas no texto da lei. Quando não há
          base legal nas fontes consultadas, o sistema informa a recusa em vez
          de responder.
        </span>
      </p>

      {showExamples ? (
        <section className="mt-12" aria-labelledby="examples-heading">
          <h2
            id="examples-heading"
            className="px-1 text-xs font-semibold tracking-wider text-ink-faint uppercase"
          >
            Comece por um exemplo
          </h2>
          <ul className="mt-3 grid gap-3">
            {EXAMPLES.map(({ label, question: example }) => (
              <li key={example}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(example);
                    setTouched(false);
                    textarea.current?.focus();
                  }}
                  className="group flex w-full items-center gap-4 rounded-lg border border-rule bg-sheet px-4 py-3.5 text-left transition-[border-color,box-shadow] duration-150 hover:border-rule-strong hover:shadow-[0_4px_12px_-6px_rgba(15,23,42,0.12)] sm:px-5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.6875rem] font-semibold tracking-wider text-ink-faint uppercase">
                      <span className="sr-only">Usar exemplo sobre </span>
                      {label[0]}
                      <span aria-hidden="true" className="mx-1.5">
                        •
                      </span>
                      <span className="sr-only">, </span>
                      {label[1]}
                    </span>
                    <span className="mt-1 block text-[0.9375rem] leading-snug text-ink">
                      {example}
                    </span>
                  </span>
                  <ArrowRightIcon />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </form>
  );
}

function ArrowUpIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-4 shrink-0 text-ink-faint transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-ink"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 8h10M8.5 3.5 13 8l-4.5 4.5" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="mt-px size-4 shrink-0 text-ink-faint"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 1.75 2.75 3.5v4.1c0 3.1 2.2 5.6 5.25 6.65 3.05-1.05 5.25-3.55 5.25-6.65V3.5L8 1.75Z" />
      <path d="m5.75 8 1.6 1.6 2.9-3.1" />
    </svg>
  );
}

function Spinner() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 animate-spin"
      fill="none"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="2"
      />
      <path
        d="M14 8a6 6 0 0 0-6-6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
