import { useCallback, useEffect, useRef, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking'; rechecking?: boolean }
  | { kind: 'error' }
  | { kind: 'guest'; account?: AccountCheck }
  | { kind: 'authenticated'; user: User; rechecked?: boolean; account?: AccountCheck };

/**
 * Состояние фоновой перепроверки аккаунта: пока оно задано, страница прежней сессии
 * остаётся смонтированной (ввод не теряется), но скрыта и недоступна для действий.
 */
export type AccountCheck = 'pending' | 'failed';

export function useSession(publicForm: boolean) {
  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const recheckRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (session.kind !== 'checking') return;
    const controller = new AbortController();
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        setSession(
          user ? { kind: 'authenticated', user, rechecked: session.rechecking } : { kind: 'guest' },
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setSession({ kind: 'error' });
      });
    return () => controller.abort();
  }, [session]);

  useEffect(() => () => recheckRef.current?.abort(), []);

  const checkSession = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    setSession({ kind: 'checking' });
  }, []);

  const onLogout = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    setSession({ kind: 'guest' });
  }, []);

  const watch = publicForm && (session.kind === 'authenticated' || session.kind === 'guest');
  const recheckSession = useReturnCheck(watch, setSession, recheckRef);
  // При повторном 401 или несовпадении автора после /me ждём явного повтора.
  const onUnauthorized = useCallback(() => {
    setSession((current) => {
      if (current.kind !== 'authenticated') return current;
      return current.rechecked ? { kind: 'error' } : { kind: 'checking', rechecking: true };
    });
  }, []);

  return { session, checkSession, onLogout, recheckSession, onUnauthorized };
}

function useReturnCheck(
  watch: boolean,
  setSession: React.Dispatch<React.SetStateAction<Session>>,
  recheckRef: React.RefObject<AbortController | null>,
) {
  const markAccount = useCallback(
    (account: AccountCheck | undefined) => {
      setSession((prev) =>
        (prev.kind === 'authenticated' || prev.kind === 'guest') && prev.account !== account
          ? { ...prev, account }
          : prev,
      );
    },
    [setSession],
  );

  const recheckSession = useCallback(() => {
    recheckRef.current?.abort();
    const controller = new AbortController();
    recheckRef.current = controller;
    // Скрываем страницу до ответа: в другой вкладке мог войти другой пользователь.
    markAccount('pending');
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        if (!user) {
          setSession({ kind: 'guest' });
          return;
        }
        setSession((prev) =>
          prev.kind === 'authenticated' &&
          prev.user.id === user.id &&
          prev.user.email === user.email
            ? { kind: 'authenticated', user: prev.user }
            : { kind: 'authenticated', user },
        );
      })
      .catch(() => {
        // Аккаунт не подтверждён: страница остаётся скрытой до успешного повтора.
        if (!controller.signal.aborted) markAccount('failed');
      });
  }, [markAccount, recheckRef, setSession]);

  useEffect(() => {
    if (!watch) return;
    const onReturn = () => {
      if (document.visibilityState !== 'hidden') {
        recheckSession();
        return;
      }
      // Скрываем заранее, чтобы при возврате на вкладку не мелькнул кадр прежней сессии.
      // Незавершённую проверку отменяем: в фоне может войти другой пользователь, и поздний
      // ответ прежнего /me не должен подтвердить аккаунт до нового возврата на вкладку.
      recheckRef.current?.abort();
      recheckRef.current = null;
      markAccount('pending');
    };
    if (document.visibilityState === 'hidden') onReturn();
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      recheckRef.current?.abort();
      markAccount(undefined);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [watch, markAccount, recheckSession, recheckRef]);

  return recheckSession;
}
