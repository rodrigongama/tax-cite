import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Whether the text of a model call may go to the trace store.
 *
 * - `public`: only public data is involved (legislation, PNCP contracts, the
 *   eval sets, a question from the anonymous demo). Prompt and answer are
 *   sent, with personal identifiers masked.
 * - `private`: a client may be involved (a call made with an API key, an
 *   uploaded document, or anything not known to be public). Only numbers are
 *   sent: model, tokens, cost, latency, run, prompt version, error.
 *
 * Private is the default: text is sent only where the code says the call is
 * public, so a path nobody marked fails closed.
 */
export type TraceContent = 'public' | 'private';

const scope = new AsyncLocalStorage<TraceContent>();
let processDefault: TraceContent = 'private';

/**
 * Runs `fn` with the given content. A scope can only narrow: `public` inside a
 * `private` scope stays private.
 */
export function withTraceContent<T>(content: TraceContent, fn: () => T): T {
  const outer = scope.getStore();
  const effective = outer === 'private' ? 'private' : content;
  return scope.run(effective, fn);
}

export function currentTraceContent(): TraceContent {
  return scope.getStore() ?? processDefault;
}

/**
 * For processes that handle only public data (the evals), so their traces can
 * be read in full. The API never calls it.
 */
export function setDefaultTraceContent(content: TraceContent): void {
  processDefault = content;
}
