import type { AnswerSource } from '../types';

export function SourcePanel({ source }: { source: AnswerSource | null }) {
  if (!source) {
    return (
      <p className="font-serif text-base text-ink-soft">
        Clique em uma fonte marcada na resposta para ler o texto da lei que o
        modelo recebeu.
      </p>
    );
  }
  return (
    <div>
      <h2 className="font-serif text-xl leading-snug">{source.citation}</h2>
      <p className="mt-1 text-sm text-ink-soft">
        {source.cited
          ? 'Citado na sua pergunta.'
          : 'Encontrado pela busca no texto da lei.'}
      </p>
      <div className="mt-4 border-l-4 border-marker pl-4">
        <p className="font-serif text-base leading-relaxed whitespace-pre-wrap">
          {source.content}
        </p>
      </div>
    </div>
  );
}
