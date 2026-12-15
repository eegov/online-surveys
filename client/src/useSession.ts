import { useCallback, useEffect, useRef, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking' }
  | { kind: 'error' }
  | { kind: 'guest' }
  | { kind: 'authenticated'; user: User; account?: AccountCheck };

/**
 * Состояние фоновой перепроверки аккаунта: пока оно задано, страница прежней сессии
 * остаётся смонтированной (ввод не теряется), но скрыта и недоступна для действий.
 */
export type AccountCheck = 'pending' | 'failed';

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const recheckRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (session.kind !== 'checking') return;
    const controller = new AbortController();
    currentUser(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return;
        setSession(user ? { kind: 'authenticated', user } : { kind: 'guest' });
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

  const markAccount = useCallback((account: AccountCheck) => {
    setSession((prev) =>
      prev.kind === 'authenticated' && prev.account !== account ? { ...prev, account } : prev,
    );
  }, []);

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
  }, [markAccount]);

  const authenticated = session.kind === 'authenticated';
  useEffect(() => {
    if (!authenticated) return;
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
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [authenticated, markAccount, recheckSession]);

  return { session, checkSession, onLogout, recheckSession };
}
