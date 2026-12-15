import { useState } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router';
import { SurveyEditorPage } from './pages/SurveyEditorPage';
import { Layout } from './components/Layout';
import { AuthPage } from './pages/AuthPage';
import { HomePage, NotFoundPage } from './pages/pages';
import { SurveyPublicationPage } from './pages/SurveyPublicationPage';
import { SurveysPage } from './pages/SurveysPage';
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
  const { session, checkSession, onLogout, onUnauthorized, recheckSession } = useSession();
  const signedIn = session.kind === 'authenticated';
  const ready = signedIn || session.kind === 'guest';
  const editor = signedIn ? (
    <SurveyEditorPage
      key={session.user.id}
      userId={session.user.id}
      onExpired={onLogout}
      onAccessLost={recheckSession}
    />
  ) : (
    <Navigate to="/login" replace />
  );

  return (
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
            path="surveys/:id/publication"
            element={
              signedIn ? (
                <SurveyPublicationPage
                  key={session.user.id}
                  onExpired={onLogout}
                  onAccessLost={recheckSession}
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
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
