import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';

const messages = {
  unpublished: 'Опрос ещё не опубликован',
  closed: 'Приём ответов закрыт',
  limitReached: 'Лимит прохождений исчерпан',
  loginRequired: 'Чтобы пройти опрос, войдите в аккаунт',
};

export type SurveyDenial = keyof typeof messages;

interface Props {
  /** Только подтверждённый сервером доступ передаётся как null. */
  reason: SurveyDenial | null;
  children?: ReactNode;
}

export function SurveyAvailability({ reason, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, [reason]);

  if (reason === null) return children;

  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        {messages[reason]}
      </h1>
      {reason === 'loginRequired' && <Link to="/login">Войти</Link>}
    </section>
  );
}
