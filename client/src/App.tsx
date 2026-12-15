import { useState } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { ResultsPage } from './pages/ResultsPage';
import { AuthPage } from './pages/AuthPage';
import { HomePage, NotFoundPage, SurveysPage } from './pages/pages';
import { useSession, type Session } from './useSession';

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
  const { session, checkSession, onLogout } = useSession();
  const signedIn = session.kind === 'authenticated';
  const ready = signedIn || session.kind === 'guest';

  return (
    <Routes>
      <Route element={<Layout session={session} retry={checkSession} onLogout={onLogout} />}>
        <Route index element={<HomePage />} />
        <Route
          path="login"
          element={<LoginRoute session={session} checkSession={checkSession} />}
        />
        <Route element={ready ? <Outlet /> : <></>}>
          <Route
            path="surveys"
            element={signedIn ? <SurveysPage /> : <Navigate to="/login" replace />}
          />
          <Route
            path="register"
            element={signedIn ? <Navigate to="/surveys" replace /> : <AuthPage mode="register" />}
          />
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
  );
}
