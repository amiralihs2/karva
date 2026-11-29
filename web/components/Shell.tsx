import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, Menu, Moon, Sun } from 'lucide-react';
import { Dialog } from './Primitives.tsx';
import type { Connection } from '../../src/domain.ts';

export const pageLabels = { home: 'Home', profile: 'Profile', tracks: 'Search tracks', settings: 'Settings' };
export type Page = keyof typeof pageLabels;
const darkPreference = window.matchMedia('(prefers-color-scheme: dark)');
function savedTheme() {
  try {
    const theme = localStorage.getItem('karva-theme');
    if (theme === 'dark' || theme === 'light') return theme;
  } catch { /* The system setting works without browser storage. */ }
}

export function Shell({ page, connection, busy, onDisconnect, children }: { page: Page; connection?: Connection; busy: boolean; onDisconnect: () => Promise<boolean>; children: ReactNode }) {
  const [theme, setTheme] = useState(savedTheme);
  const [systemDark, setSystemDark] = useState(darkPreference.matches);
  const [disconnecting, setDisconnecting] = useState(false);
  const account = useRef<HTMLDetailsElement>(null);
  const navigation = useRef<HTMLDetailsElement>(null);
  const dark = theme ? theme === 'dark' : systemDark;
  useEffect(() => {
    const sync = () => setSystemDark(darkPreference.matches);
    darkPreference.addEventListener('change', sync);
    return () => darkPreference.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e171c' : '#f5f7f8');
  }, [dark]);
  useEffect(() => { if (account.current) account.current.open = false; }, [page]);
  const toggleTheme = () => {
    const next = dark ? 'light' : 'dark';
    setTheme(next);
    try { localStorage.setItem('karva-theme', next); } catch { /* Theme remains active for this session. */ }
  };

  const themeLabel = dark ? 'Switch to light mode' : 'Switch to dark mode';
  const themeButton = <button className="icon-button theme-button" onClick={toggleTheme} title={themeLabel} aria-label={themeLabel}>{dark ? <Sun /> : <Moon />}</button>;
  const isHome = page === 'home';
  const navigationLinks = (onClick?: () => void) => (Object.entries(pageLabels) as [Page, string][]).map(([id, label]) =>
    <a key={id} href={`#/${id}`} aria-current={page === id ? 'page' : undefined} onClick={onClick}>{label}</a>);

  return <div className={`app-shell${isHome ? ' home-themed' : ''}`}>
    <a href="#main" className="skip-link" onClick={event => {
      event.preventDefault();
      document.getElementById('main')?.focus();
    }}>Skip to content</a>
    <header className="topbar">
      <div className="topbar-inner">
        <a href="#/home" className="karva-brand"><span className="karva-mark" aria-hidden="true">K</span><strong>Karva</strong><span lang="fa">کاروا</span></a>
        <nav className="top-nav" aria-label="Workspace navigation">
          {navigationLinks()}
        </nav>
        <div className="topbar-tools">
          {isHome ? themeButton : null}
          <details ref={account} className="account-menu" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }}>
            <summary aria-label={connection?.connected ? 'ChatGPT connected' : 'ChatGPT connection'}>
              <span className={`status-dot ${connection?.connected ? 'connected' : ''}`} />
              <span className="connection-status">{!isHome && connection?.connected ? 'ChatGPT connected' : 'ChatGPT'}</span><ChevronDown />
            </summary>
            <div className="account-content">
              <strong>{connection?.connected ? 'ChatGPT connected' : 'Connect ChatGPT'}</strong>
              {connection?.email ? <p>{connection.email}</p> : null}
              {connection?.model ? <p>{connection.model}</p> : null}
              {connection?.connected ? <p>Analyses started in Karva this week · {connection.analysesThisWeek ?? 0}</p> : null}
              <a href="#/settings" onClick={() => { if (account.current) account.current.open = false; }}>Connection settings</a>
              {connection?.connected ? <>
                <a href="https://chatgpt.com/#settings" target="_blank" rel="noreferrer">Manage plan and usage <ArrowUpRight /></a>
                <button className="home-link disconnect-link" disabled={busy} onClick={() => { if (account.current) account.current.open = false; setDisconnecting(true); }}>Disconnect</button>
              </> : null}
            </div>
          </details>
          {isHome ? null : themeButton}
          {isHome ? <details className="home-navigation" ref={navigation} onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }}>
            <summary className="icon-button" aria-label="Workspace menu"><Menu /></summary>
            <nav aria-label="Workspace navigation">{navigationLinks(() => { if (navigation.current) navigation.current.open = false; })}</nav>
          </details> : null}
        </div>
      </div>
    </header>
    {disconnecting ? <Dialog title="Disconnect ChatGPT?" onClose={() => setDisconnecting(false)}>
      <p>Your CV, profile, and search tracks will stay in Karva. You can reconnect ChatGPT from Settings.</p>
      <div className="button-row"><button className="button secondary" onClick={() => setDisconnecting(false)}>Cancel</button>
        <button className="button primary" disabled={busy} onClick={() => { void onDisconnect().then(() => setDisconnecting(false)); }}>Disconnect ChatGPT</button></div>
    </Dialog> : null}
    <main className="canvas" id="main" tabIndex={-1}>{children}</main>
  </div>;
}
