import { Navigate, Outlet, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { AuthPage } from './pages/AuthPage';
import { HomePage, NotFoundPage, SurveysPage } from './pages/pages';
import { useSession } from './useSession';

export default function App() {
  const { session, retry, onLogin, onLogout } = useSession();
  const signedIn = session.kind === 'authenticated';
  const ready = signedIn || session.kind === 'guest';

  return (
    <Routes>
      <Route element={<Layout session={session} retry={retry} onLogout={onLogout} />}>
        <Route index element={<HomePage />} />
        <Route element={ready ? <Outlet /> : <></>}>
          <Route
            path="surveys"
            element={signedIn ? <SurveysPage /> : <Navigate to="/login" replace />}
          />
          <Route element={signedIn ? <Navigate to="/surveys" replace /> : <Outlet />}>
            <Route
              path="login"
              element={
                <AuthPage
                  key="login"
                  mode="login"
                  onLogin={onLogin}
                  loginFailed={session.kind === 'guest' && session.loginFailed}
                />
              }
            />
            <Route path="register" element={<AuthPage key="register" mode="register" />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
