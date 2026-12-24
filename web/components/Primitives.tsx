import { useEffect, useRef, type ReactNode } from 'react';
import { Check, Info, TriangleAlert, X } from 'lucide-react';
import { setupProgress } from '../../src/facts.ts';
import type { Workspace } from '../../src/domain.ts';

export function PageIntro({ title, children }: { title: string; children: ReactNode }) { return <header className="page-intro"><h1>{title}</h1><p>{children}</p></header>; }
export function Notice({ children, tone }: { children: ReactNode; tone?: 'error' | 'warning' }) { return <div className={`notice ${tone ?? ''}`} role={tone === 'error' ? 'alert' : 'status'}>{tone ? <TriangleAlert /> : <Info />}<div>{children}</div></div>; }

export function Steps({ workspace, current }: { workspace: Workspace; current: 'import' | 'review' | 'tracks' }) {
  const progress = setupProgress(workspace);
  const steps = [
    { id: 'import', label: 'Import CV', done: progress.imported, href: '#/profile' },
    { id: 'review', label: 'Review profile', done: progress.reviewed, href: '#/profile' },
    { id: 'tracks', label: 'Approve search tracks', done: progress.tracksReady, href: '#/tracks' },
  ];
  return <nav aria-label="Setup progress"><ol className="setup-steps">{steps.map(({ id, label, done, href }, index) => <li key={id} className={done ? 'done' : ''}>
    <a href={href} aria-current={id === current ? 'step' : undefined}><span className="step-mark" aria-hidden="true">{done ? <Check /> : index + 1}</span>{label}<span className="visually-hidden">{done ? ' (done)' : ' (to do)'}</span></a>
  </li>)}</ol></nav>;
}

/** Moves focus to an element after the next paint, for actions that remove the button that was pressed. */
export const focusSoon = (id: string) => { window.setTimeout(() => document.getElementById(id)?.focus(), 0); };

export function Dialog({ title, error, onClose, children }: { title: string; error?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useEffect(() => { const dialog = ref.current; const opener = document.activeElement; dialog?.showModal(); dialog?.querySelector<HTMLElement>('textarea, input, select')?.focus(); return () => { dialog?.close(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); }; }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={onClose} onMouseDown={event => {
      const box = event.currentTarget.getBoundingClientRect();
      pressedBackdrop.current = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    }}
    // Selecting text and letting go outside the dialog also ends as a click on the backdrop.
    onClick={event => { if (pressedBackdrop.current && event.target === event.currentTarget) onClose(); }}><header><h2 id="dialog-title" className="card-title">{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X /></button></header>{error ? <Notice tone="error">{error}</Notice> : null}{children}</dialog>;
}
