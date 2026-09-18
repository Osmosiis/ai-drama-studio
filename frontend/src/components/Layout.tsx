import type { ReactNode } from "react";
import { Link } from "react-router-dom";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="shell">
      <header className="app-header">
        <Link to="/" className="brand">
          AI Drama Studio <span>· internal</span>
        </Link>
        <nav className="row">
          <Link to="/">
            <button type="button" className="ghost">
              Projects
            </button>
          </Link>
          <Link to="/projects/new">
            <button type="button" className="primary">
              New project
            </button>
          </Link>
        </nav>
      </header>
      {children}
    </div>
  );
}
