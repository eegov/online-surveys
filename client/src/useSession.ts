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

/** Подписка на уход со вкладки и возврат на неё, пока активна сессия автора. */
function useTabReturn(
  publicForm: boolean,
  active: boolean,
  onVisible: () => void,
  onHidden: () => void,
) {
  useEffect(() => {
    if (!active) return;
    let subscribed = true;
    const onReturn = () => {
      if (document.visibilityState === 'hidden') onHidden();
      // После всех обработчиков этого события: если страница (список #24) уже начала
      // полную проверку, фоновая её не дублирует независимо от порядка подписок.
      else if (publicForm) onVisible();
      else
        queueMicrotask(() => {
          if (subscribed && document.visibilityState !== 'hidden') onVisible();
        });
    };
    if (document.visibilityState === 'hidden') onHidden();
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      subscribed = false;
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [publicForm, active, onVisible, onHidden]);
}

/** Тот же аккаунт сохраняет объект пользователя и ключ страницы, другой даёт новую сессию. */
function confirmAccount(prev: Session, user: User): Session {
  return prev.kind === 'authenticated' && prev.user.id === user.id && prev.user.email === user.email
    ? { kind: 'authenticated', user: prev.user, rechecked: prev.rechecked }
    : { kind: 'authenticated', user };
}

export function useSession(publicForm: boolean) {
  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const recheckRef = useRef<AbortController | null>(null);
  // Полная проверка (checking) уже идёт: фоновая перепроверка её не дублирует.
  const fullCheckRef = useRef(true);

  useFullCheck(session, setSession, fullCheckRef);

  const checkSession = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    // Ставим синхронно: список из #24 вызывает checkSession в том же событии focus,
    // а фоновая перепроверка проверяет флаг в микрозадаче после всех обработчиков.
    fullCheckRef.current = true;
    setSession({ kind: 'checking' });
  }, []);

  // При повторном 401 или несовпадении автора после /me ждём явного повтора.
  const onUnauthorized = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    setSession((current) => {
      if (current.kind !== 'authenticated') return current;
      return current.rechecked ? { kind: 'error' } : { kind: 'checking', rechecking: true };
    });
  }, []);

  const onLogout = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    fullCheckRef.current = false;
    setSession({ kind: 'guest' });
  }, []);

  const markAccount = useCallback((account: AccountCheck | undefined) => {
    setSession((prev) =>
      (prev.kind === 'authenticated' || prev.kind === 'guest') && prev.account !== account
        ? { ...prev, account }
        : prev,
    );
  }, []);

  const recheckSession = useCallback(() => {
    if (fullCheckRef.current || (recheckRef.current && !recheckRef.current.signal.aborted)) return;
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
        setSession((prev) => confirmAccount(prev, user));
      })
      .catch(() => {
        // Аккаунт не подтверждён: страница остаётся скрытой до успешного повтора.
        if (!controller.signal.aborted) markAccount('failed');
      })
      .finally(() => {
        if (recheckRef.current === controller) recheckRef.current = null;
      });
  }, [markAccount]);

  // Скрываем заранее, чтобы при возврате на вкладку не мелькнул кадр прежней сессии.
  // Незавершённую проверку отменяем: в фоне может войти другой пользователь, и поздний
  // ответ прежнего /me не должен подтвердить аккаунт до нового возврата на вкладку.
  const hideAccount = useCallback(() => {
    recheckRef.current?.abort();
    recheckRef.current = null;
    markAccount('pending');
  }, [markAccount]);

  useEffect(
    () => () => {
      recheckRef.current?.abort();
      recheckRef.current = null;
      markAccount(undefined);
    },
    [publicForm, markAccount],
  );

  useTabReturn(
    publicForm,
    session.kind === 'authenticated' || (publicForm && session.kind === 'guest'),
    recheckSession,
    hideAccount,
  );

  return { session, checkSession, onLogout, onUnauthorized, recheckSession };
}

function useFullCheck(
  session: Session,
  setSession: React.Dispatch<React.SetStateAction<Session>>,
  fullCheckRef: React.RefObject<boolean>,
) {
  useEffect(() => {
    if (session.kind !== 'checking') return;
    fullCheckRef.current = true;
    const { rechecking } = session;
    let active: AbortController | undefined;

    // В состоянии checking список уже размонтирован. При повторном уходе
    // отменяем его /me и остаёмся в checking до свежего ответа после возврата.
    function checkVisible() {
      if (document.visibilityState === 'hidden') {
        active?.abort();
        active = undefined;
        return;
      }
      if (active) return;
      active = new AbortController();
      const { signal } = active;
      currentUser(signal)
        .then((user) => {
          if (signal.aborted) return;
          fullCheckRef.current = false;
          setSession(
            user ? { kind: 'authenticated', user, rechecked: rechecking } : { kind: 'guest' },
          );
        })
        .catch(() => {
          if (signal.aborted) return;
          fullCheckRef.current = false;
          setSession({ kind: 'error' });
        });
    }

    document.addEventListener('visibilitychange', checkVisible);
    checkVisible();
    return () => {
      active?.abort();
      document.removeEventListener('visibilitychange', checkVisible);
    };
  }, [session, setSession, fullCheckRef]);
}
