import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useMatch,
  UNSAFE_NavigationContext,
} from 'react-router';
import { SurveyEditorPage } from './pages/SurveyEditorPage';
import { Layout } from './components/Layout';
import { ResponsePage } from './pages/ResponsePage';
import { ResultsPage } from './pages/ResultsPage';
import { AuthPage } from './pages/AuthPage';
import { HomePage, NotFoundPage } from './pages/pages';
import { SurveysPage } from './pages/SurveysPage';
import { useSession, type Session } from './useSession';

function historyIndex(): number {
  return window.navigation?.currentEntry?.index ?? window.history.state?.idx;
}

function useBrowserPopGuard(message: MutableRefObject<string | null>) {
  const location = useLocation();
  const source = useRef({
    state: window.history.state,
    url: window.location.href,
    index: historyIndex(),
  });
  useLayoutEffect(() => {
    source.current = {
      state: window.history.state,
      url: window.location.href,
      index: historyIndex(),
    };
  }, [location]);

  // Подключаемся при монтировании до родительского BrowserRouter. В Chrome
  // поздняя подписка на window даже с capture может пропустить размонтирование формы.
  useLayoutEffect(() => {
    let restoring = false;
    const onPopState = (event: PopStateEvent) => {
      const { state, url, index } = source.current;
      if (restoring && window.location.href === url && historyIndex() === index) {
        restoring = false;
        event.stopImmediatePropagation();
        return;
      }
      if (!message.current || (!restoring && window.confirm(message.current))) return;
      event.stopImmediatePropagation();
      const delta = index - historyIndex();
      if (Number.isInteger(delta) && delta !== 0) {
        restoring = true;
        window.history.go(delta);
      } else {
        restoring = false;
        window.history.replaceState(state, '', url);
      }
    };
    window.addEventListener('popstate', onPopState, true);
    return () => window.removeEventListener('popstate', onPopState, true);
  }, [message]);
}

function GuardedNavigation({
  leaveMessageRef,
  children,
}: {
  leaveMessageRef: MutableRefObject<string | null>;
  children: ReactNode;
}) {
  useBrowserPopGuard(leaveMessageRef);
  const navContext = useContext(UNSAFE_NavigationContext);
  const guardedValue = useMemo(() => {
    const base = navContext.navigator;
    const allowLeave = () => {
      const msg = leaveMessageRef.current;
      return !msg || window.confirm(msg);
    };
    const guardedNavigator: typeof base = {
      ...base,
      createHref: (to) => base.createHref(to),
      push: (to, state, opts) => {
        if (allowLeave()) base.push(to, state, opts);
      },
      replace: (to, state, opts) => base.replace(to, state, opts),
      go: (delta) => {
        if (allowLeave()) base.go(delta);
      },
    };
    return { ...navContext, navigator: guardedNavigator };
  }, [navContext, leaveMessageRef]);

  return (
    <UNSAFE_NavigationContext.Provider value={guardedValue}>
      {children}
    </UNSAFE_NavigationContext.Provider>
  );
}

function LoginRoute({ session, checkSession }: { session: Session; checkSession: () => void }) {
  const [submitted, setSubmitted] = useState(false);
  if (session.kind === 'authenticated') return <Navigate to="/surveys" replace />;
  if (session.kind !== 'guest') return null;

  function confirmLogin() {
    setSubmitted(true);
    checkSession();
  }

  return <AuthPage mode="login" onLogin={confirmLogin} loginFailed={submitted} />;
}

export default function App() {
  const { session, checkSession, onLogout, onUnauthorized, recheckSession } = useSession(
    !!useMatch('/s/:publicId'),
  );
  const leaveMessageRef = useRef<string | null>(null);
  const signedIn = session.kind === 'authenticated';
  const ready = signedIn || session.kind === 'guest';
  const response = <ResponsePage sessionId={signedIn ? session.user.id : undefined} />;
  const editor = signedIn ? (
    <SurveyEditorPage
      leaveMessageRef={leaveMessageRef}
      key={session.user.id}
      userId={session.user.id}
      onExpired={onLogout}
    />
  ) : (
    <Navigate to="/login" replace />
  );

  return (
    <GuardedNavigation leaveMessageRef={leaveMessageRef}>
      <Routes>
        <Route
          element={
            <Layout
              session={session}
              retry={checkSession}
              recheck={recheckSession}
              onLogout={onLogout}
            />
          }
        >
          <Route index element={<HomePage />} />
          <Route
            path="login"
            element={<LoginRoute session={session} checkSession={checkSession} />}
          />
          <Route element={ready ? <Outlet /> : <></>}>
            <Route path="s/:publicId" element={response} />
            <Route
              path="surveys"
              element={
                signedIn ? (
                  <SurveysPage
                    key={session.user.id}
                    userId={session.user.id}
                    checkSession={checkSession}
                    onUnauthorized={onUnauthorized}
                  />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
            <Route
              path="register"
              element={signedIn ? <Navigate to="/surveys" replace /> : <AuthPage mode="register" />}
            />
            <Route path="surveys/new" element={editor} />
            <Route path="surveys/:id/edit" element={editor} />
            <Route
              path="surveys/:id/results"
              element={
                signedIn ? (
                  <ResultsPage
                    userId={session.user.id}
                    onExpired={onLogout}
                    checkSession={checkSession}
                  />
                ) : (
                  <Navigate to="/login" replace />
                )
              }
            />
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </GuardedNavigation>
  );
}
