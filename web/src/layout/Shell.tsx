import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../session';

const AUTH_LINKS = [
  ['/aplicacoes', 'Aplicações'],
  ['/produtos', 'Produtos'],
  ['/clientes-oauth', 'Clientes OAuth'],
  ['/administradores', 'Administradores'],
] as const;

function Disabled({ label, soon = true }: { label: string; soon?: boolean }) {
  return (
    <div className="menu-item disabled" aria-disabled="true">
      {label}
      {soon && <small> em breve</small>}
    </div>
  );
}

export function Shell() {
  const { email, logout } = useSession();
  return (
    <div className="shell">
      <aside className="sidebar">
        <nav aria-label="Menu principal">
          <Disabled label="Organizações" />
          <div className="menu-section">Autenticação</div>
          {AUTH_LINKS.map(([to, label]) => (
            <NavLink key={to} to={to} className="menu-item">
              {label}
            </NavLink>
          ))}
          <Disabled label="Cobrança" />
          <Disabled label="Histórico" soon={false} />
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <span>{email}</span>
          <button type="button" onClick={() => void logout()}>Sair</button>
        </header>
        <section className="content">
          <Outlet />
        </section>
      </div>
    </div>
  );
}
