import { Fragment } from 'react';
import { splitCitations } from '../lib/citations';
import { ReadingSources } from './ReadingSources';
import type { AnswerResult, AnswerSource } from '../types';

interface Props {
  result: AnswerResult;
  /** The answer is still being written: its text and sources are provisional. */
  draft?: boolean;
  /** Sources the search found that the answer did not cite. */
  otherSources?: AnswerSource[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClarify: (norm: string) => void;
}

function SourceMarker({
  source,
  id,
  selected,
  onSelect,
}: {
  source: AnswerSource | undefined;
  id: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  if (!source) return null;
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      aria-pressed={selected}
      aria-label={`Ler a fonte: ${source.citation}`}
      title={source.citation}
      className={`mx-0.5 rounded-sm px-1.5 align-baseline font-sans text-[0.7em] font-semibold ${
        selected ? 'bg-ink text-sheet' : 'bg-marker text-ink hover:bg-marker/70'
      }`}
    >
      {id}
    </button>
  );
}

function SourceList({
  sources,
  selectedId,
  onSelect,
  muted = false,
}: {
  sources: AnswerSource[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  muted?: boolean;
}) {
  return (
    <ul className="mt-2 flex flex-col gap-1">
      {sources.map((source) => (
        <li key={source.id}>
          <button
            type="button"
            onClick={() => onSelect(source.id)}
            aria-pressed={selectedId === source.id}
            className="flex w-full items-baseline gap-3 rounded-sm px-2 py-1 text-left hover:bg-marker/40 aria-pressed:bg-marker/60"
          >
            <span
              className={`rounded-sm px-1.5 text-xs font-semibold ${muted ? 'bg-rule' : 'bg-marker'}`}
            >
              {source.id}
            </span>
            <span
              className={`font-serif text-base ${muted ? 'text-ink-soft' : ''}`}
            >
              {source.citation}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Paragraphs({
  text,
  sources,
  selectedId,
  onSelect,
}: {
  text: string;
  sources: AnswerSource[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const byId = new Map(sources.map((source) => [source.id, source]));
  return (
    <>
      {text.split(/\n{2,}/).map((paragraph, index) => (
        <p key={index} className="mt-4 first:mt-0">
          {splitCitations(paragraph).map((part, i) =>
            part.kind === 'text' ? (
              <Fragment key={i}>{part.value}</Fragment>
            ) : (
              <Fragment key={i}>
                {part.ids.map((id) => (
                  <SourceMarker
                    key={id}
                    id={id}
                    source={byId.get(id)}
                    selected={selectedId === id}
                    onSelect={onSelect}
                  />
                ))}
              </Fragment>
            ),
          )}
        </p>
      ))}
    </>
  );
}

export function AnswerView({
  result,
  draft = false,
  otherSources = [],
  selectedId,
  onSelect,
  onClarify,
}: Props) {
  const heading =
    result.status === 'answered'
      ? 'Resposta'
      : result.status === 'refused'
        ? 'Sem base nas fontes'
        : 'Falta um dado para responder';

  return (
    <article aria-labelledby="answer-heading">
      <h2 id="answer-heading" className="font-serif text-2xl">
        {heading}
      </h2>

      <div className="mt-3 font-serif text-lg leading-relaxed">
        {draft && !result.text ? (
          <ReadingSources sources={result.sources} />
        ) : null}
        <Paragraphs
          text={result.text}
          sources={result.sources}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      </div>

      {result.status === 'clarify' && result.candidates?.length ? (
        <div className="mt-4">
          <p className="text-sm text-ink-soft">Em qual norma está o artigo?</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {result.candidates.map((norm) => (
              <li key={norm}>
                <button
                  type="button"
                  onClick={() => onClarify(norm)}
                  className="rounded-sm border border-ink bg-sheet px-3 py-1.5 font-medium hover:bg-marker"
                >
                  {norm}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.status === 'answered' && result.provisions?.length ? (
        <section className="mt-6" aria-labelledby="provisions-heading">
          <h3 id="provisions-heading" className="font-serif text-lg">
            Dispositivos em que a resposta se apoia
          </h3>
          <ul className="mt-1 list-disc pl-5 font-serif text-base">
            {result.provisions.map((provision) => (
              <li key={`${provision.norm}:${provision.key}`}>
                {provision.raw}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {result.status === 'answered' && result.sources.length ? (
        <section className="mt-6" aria-labelledby="sources-heading">
          <h3 id="sources-heading" className="font-serif text-lg">
            {draft ? 'Fontes encontradas na busca' : 'Fontes citadas'}
          </h3>
          <SourceList
            sources={result.sources}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        </section>
      ) : null}

      {!draft && result.status !== 'refused' && otherSources.length > 0 ? (
        <section className="mt-6" aria-labelledby="others-heading">
          <h3 id="others-heading" className="font-serif text-lg">
            {result.sources.length > 0
              ? 'Outras fontes lidas, não citadas'
              : 'Fontes que a busca encontrou'}
          </h3>
          <SourceList
            muted
            sources={otherSources}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        </section>
      ) : null}

      {result.reviewNote ? (
        <p className="mt-8 border-l-4 border-marker pl-3 text-sm text-ink-soft">
          {result.reviewNote}
        </p>
      ) : null}
    </article>
  );
}
