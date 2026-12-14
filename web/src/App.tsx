import { Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './layout/Shell';
import { LoginPage } from './pages/LoginPage';
import { MfaEnrollPage } from './pages/MfaEnrollPage';
import { MfaPage } from './pages/MfaPage';
import { ApplicationForm } from './pages/applications/ApplicationForm';
import { ApplicationsPage } from './pages/applications/ApplicationsPage';
import { ProductForm } from './pages/products/ProductForm';
import { ProductsPage } from './pages/products/ProductsPage';
import { SessionProvider, useSession } from './session';

function RequireActive() {
  const { status } = useSession();
  if (status === 'loading') return <p className="center">Carregando…</p>;
  if (status !== 'active') return <Navigate to="/login" replace />;
  return <Shell />;
}

function Placeholder({ title }: { title: string }) {
  return <h1>{title}</h1>;
}

const SCREENS: [string, string][] = [
  ['clientes-oauth', 'Clientes OAuth'],
  ['clientes-oauth/:id', 'Cliente OAuth'],
  ['administradores', 'Administradores'],
];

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
          {SCREENS.map(([path, title]) => (
            <Route key={path} path={path} element={<Placeholder title={title} />} />
          ))}
        </Route>
        <Route path="*" element={<Navigate to="/aplicacoes" replace />} />
      </Routes>
    </SessionProvider>
  );
}

