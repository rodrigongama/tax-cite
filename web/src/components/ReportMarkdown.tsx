import Markdown from 'react-markdown';

/**
 * A review report as the reader will see it. Raw HTML in the Markdown is not
 * rendered (react-markdown's default), so text from a contract or a model
 * cannot inject markup.
 */
export function ReportMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="space-y-3 text-[0.9375rem] leading-relaxed text-ink">
      <Markdown
        components={{
          h1: (props) => (
            <h3 className="font-serif text-xl font-medium" {...props} />
          ),
          h2: (props) => (
            <h4 className="pt-3 font-serif text-lg font-medium" {...props} />
          ),
          h3: (props) => <h5 className="pt-2 font-medium" {...props} />,
          ul: (props) => <ul className="list-disc space-y-1 pl-5" {...props} />,
          ol: (props) => (
            <ol className="list-decimal space-y-1 pl-5" {...props} />
          ),
          em: (props) => <em className="text-ink-soft" {...props} />,
          hr: () => <hr className="border-rule" />,
          a: ({ children }) => <span className="text-link">{children}</span>,
        }}
      >
        {markdown}
      </Markdown>
    </div>
  );
}
