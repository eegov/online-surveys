import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { openSurvey, submitSurvey, type Refusal } from '../api/publicSurvey';
import { ResponseForm } from '../components/ResponseForm';
import type { ResponseAnswer } from '../components/response';

const messages = {
  unpublished: 'Опрос ещё не опубликован',
  closed: 'Приём ответов закрыт',
  limitReached: 'Лимит прохождений исчерпан',
  loginRequired: 'Чтобы пройти опрос, войдите в аккаунт',
  FORM_EXPIRED: 'Срок действия формы истёк',
  forbidden: 'Форма недоступна',
};

function Refused({ reason }: { reason: Refusal }) {
  return (
    <section>
      <h1 tabIndex={-1} ref={(node) => node?.focus()}>
        {messages[reason]}
      </h1>
      {reason === 'loginRequired' && <Link to="/login">Войти</Link>}
    </section>
  );
}

function Attempt({ publicId }: { publicId: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof openSurvey>> | 'failed'>();
  const controller = useRef<AbortController>(null);
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    openSurvey(publicId, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setResult(value);
      })
      .catch(() => {
        if (!request.signal.aborted) setResult('failed');
      });
    return () => request.abort();
  }, [publicId]);

  if (!result) return <p role="status">Открываем опрос…</p>;
  if (result === 'failed')
    return <p role="alert">Не удалось открыть опрос. Обновите страницу, чтобы повторить запрос.</p>;
  if (typeof result === 'string') return <Refused reason={result} />;
  const { key, form } = result;

  async function send(answers: ResponseAnswer[]) {
    const reason = await submitSurvey(publicId, controller.current!.signal, key, answers);
    if (reason) {
      setResult(reason);
      throw new Error('Форма недоступна');
    }
  }

  return <ResponseForm key={key} survey={form} onSubmit={send} />;
}

export function ResponsePage({ sessionId }: { sessionId?: string | number }) {
  const { publicId } = useParams<'publicId'>();
  // Округлённые id соседних аккаунтов могут дать один ключ React и оставить прежний ввод.
  if (typeof sessionId === 'number' && !Number.isSafeInteger(sessionId))
    return <p role="alert">Не удалось проверить аккаунт. Обновите страницу.</p>;
  return <Attempt key={JSON.stringify([publicId, sessionId])} publicId={publicId!} />;
}
