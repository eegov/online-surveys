import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { fetchResults } from '../api/results';
import { SurveyResults, type SurveyResultsData } from '../components/SurveyResults';

interface Props {
  userId: number | string;
  onExpired: () => void;
  checkSession: () => void;
}

type State = 'loading' | 'changed' | 'forbidden' | 'error' | SurveyResultsData;

function ResultsView({ id, userId, onExpired, checkSession }: Props & { id: string }) {
  const [state, setState] = useState<State>('loading');

  useEffect(() => {
    if (state !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    fetchResults(id, userId, signal)
      .then((result) => {
        if (signal.aborted) return;
        if (result === 'expired') onExpired();
        else setState(result);
      })
      .catch(() => {
        if (!signal.aborted) setState('error');
      });
    return () => controller.abort();
  }, [id, userId, onExpired, state]);

  if (state === 'changed')
    return (
      <section>
        <p role="alert">Аккаунт изменился. Проверьте сессию, чтобы открыть результаты.</p>
        <button type="button" onClick={checkSession}>
          Проверить сессию
        </button>
      </section>
    );
  if (state === 'error')
    return <SurveyResults status="error" onRetry={() => setState('loading')} />;
  if (typeof state === 'string') return <SurveyResults status={state} />;
  return <SurveyResults status="ready" data={state} />;
}

export function ResultsPage(props: Props) {
  const { id } = useParams<'id'>();
  const { checkSession } = props;
  const [hidden, setHidden] = useState(document.visibilityState === 'hidden');
  useEffect(() => {
    function refresh() {
      if (document.visibilityState === 'visible') checkSession();
      else setHidden(true);
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    function hide() {
      setHidden(true);
    }
    window.addEventListener('pagehide', hide);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [checkSession]);

  if (hidden) return null;
  return (
    <>
      <Link to="/surveys">К списку опросов</Link>
      <ResultsView key={JSON.stringify([id, props.userId])} id={id!} {...props} />
    </>
  );
}
