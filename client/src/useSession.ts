import { useCallback, useEffect, useState } from 'react';
import { currentUser, type User } from './api/auth';

export type Session =
  | { kind: 'checking'; rechecking?: boolean }
  | { kind: 'error' }
  | { kind: 'guest' }
  | { kind: 'authenticated'; user: User; rechecked?: boolean };

export function useSession() {
  const [session, setSession] = useState<Session>({ kind: 'checking' });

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

  // Если /me подтверждает вход, а защищённый запрос снова получает 401, ждём явного повтора.
  const onUnauthorized = useCallback(() => {
    setSession((current) => {
      if (current.kind !== 'authenticated') return current;
      return current.rechecked ? { kind: 'error' } : { kind: 'checking', rechecking: true };
    });
  }, []);

  return {
    onUnauthorized,
    session,
    checkSession: () => setSession({ kind: 'checking' }),
    onLogout: () => setSession({ kind: 'guest' }),
  };
}
