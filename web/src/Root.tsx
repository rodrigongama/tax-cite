import { useEffect, useState } from 'react';
import { App } from './App';
import { ReviewPage } from './ReviewPage';

const onReview = () => window.location.hash.startsWith('#revisao');

/** Two screens, chosen by the address: questions, and contract reviews (#revisao). */
export function Root() {
  const [review, setReview] = useState(onReview);

  useEffect(() => {
    const onHash = () => setReview(onReview());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const link = (active: boolean) =>
    `rounded-md px-3 py-1.5 ${
      active
        ? 'bg-sheet font-medium text-ink shadow-sm'
        : 'text-ink-soft hover:text-ink'
    }`;

  return (
    <>
      <nav
        aria-label="Seções"
        className="mx-auto flex max-w-3xl justify-end gap-1 px-5 pt-4 text-sm sm:px-8"
      >
        <a
          href="#"
          className={link(!review)}
          aria-current={!review ? 'page' : undefined}
        >
          Perguntar
        </a>
        <a
          href="#revisao"
          className={link(review)}
          aria-current={review ? 'page' : undefined}
        >
          Revisar contrato
        </a>
      </nav>
      {review ? <ReviewPage /> : <App />}
    </>
  );
}
