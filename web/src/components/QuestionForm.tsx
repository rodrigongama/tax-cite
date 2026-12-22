import { useState } from 'react';
import { MAX_QUESTION_LENGTH } from '../lib/api';

const EXAMPLES = [
  'Quem é contribuinte do ITCMD na transmissão causa mortis e na transmissão por doação?',
  'O que é "nanoempreendedor" para fins de IBS e CBS?',
  'O art. 185-A permite ao juiz tornar indisponíveis os bens do devedor tributário. Essa indisponibilidade pode ultrapassar o valor da dívida?',
];

interface Props {
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (question: string) => void;
}

export function QuestionForm({ loading, value, onChange, onSubmit }: Props) {
  const [touched, setTouched] = useState(false);
  const question = value.trim();
  const tooLong = value.length > MAX_QUESTION_LENGTH;
  const canSubmit = question.length > 0 && !tooLong && !loading;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (canSubmit) onSubmit(question);
      }}
    >
      <label htmlFor="question" className="block font-serif text-xl">
        Qual é a sua pergunta?
      </label>
      <textarea
        id="question"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={4}
        aria-describedby="question-help"
        aria-invalid={tooLong}
        placeholder="Escreva como perguntaria a um colega. Pode citar o artigo e a lei."
        className="mt-2 w-full resize-y rounded-sm border border-ink-soft/50 bg-sheet p-3 font-serif text-lg leading-snug placeholder:text-ink-soft/70"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            setTouched(true);
            if (canSubmit) onSubmit(question);
          }
        }}
      />
      <div className="mt-1 flex items-center justify-between gap-4 text-sm">
        <p
          id="question-help"
          className={tooLong ? 'text-alert' : 'text-ink-soft'}
        >
          {tooLong
            ? `Reduza em ${value.length - MAX_QUESTION_LENGTH} caracteres.`
            : touched && question.length === 0
              ? 'Escreva uma pergunta para continuar.'
              : `${value.length} de ${MAX_QUESTION_LENGTH} caracteres`}
        </p>
        <button
          type="submit"
          disabled={loading}
          className="rounded-sm bg-ink px-5 py-2 font-medium text-sheet hover:bg-ink/90 disabled:cursor-wait disabled:opacity-60"
        >
          {loading ? 'Buscando na lei…' : 'Perguntar'}
        </button>
      </div>

      <div className="mt-5">
        <p className="text-sm text-ink-soft">Ou comece por um exemplo:</p>
        <ul className="mt-2 flex flex-col gap-2">
          {EXAMPLES.map((example) => (
            <li key={example}>
              <button
                type="button"
                onClick={() => onChange(example)}
                className="text-left font-serif text-base leading-snug text-link underline decoration-link/40 underline-offset-2 hover:decoration-link"
              >
                {example}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </form>
  );
}
