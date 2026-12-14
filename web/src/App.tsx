import { Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './layout/Shell';
import { LoginPage } from './pages/LoginPage';
import { MfaEnrollPage } from './pages/MfaEnrollPage';
import { MfaPage } from './pages/MfaPage';
import { AdminsPage } from './pages/admins/AdminsPage';
import { ApplicationForm } from './pages/applications/ApplicationForm';
import { ApplicationsPage } from './pages/applications/ApplicationsPage';
import { ClientAppForm } from './pages/client-apps/ClientAppForm';
import { ClientAppsPage } from './pages/client-apps/ClientAppsPage';
import { ProductForm } from './pages/products/ProductForm';
import { ProductsPage } from './pages/products/ProductsPage';
import { SessionProvider, useSession } from './session';

function RequireActive() {
  const { status } = useSession();
  if (status === 'loading') return <p className="center">Carregando…</p>;
  if (status !== 'active') return <Navigate to="/login" replace />;
  return <Shell />;
}

/** Must be rendered inside a Router (BrowserRouter with basename "/admin" in main.tsx). */
export function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/mfa" element={<MfaPage />} />
        <Route path="/mfa/ativar" element={<MfaEnrollPage />} />
        <Route element={<RequireActive />}>
          <Route path="aplicacoes" element={<ApplicationsPage />} />
          <Route path="aplicacoes/:id" element={<ApplicationForm />} />
          <Route path="produtos" element={<ProductsPage />} />
          <Route path="produtos/:id" element={<ProductForm />} />
          <Route path="clientes-oauth" element={<ClientAppsPage />} />
          <Route path="clientes-oauth/:id" element={<ClientAppForm />} />
          <Route path="administradores" element={<AdminsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/aplicacoes" replace />} />
      </Routes>
    </SessionProvider>
  );
}

