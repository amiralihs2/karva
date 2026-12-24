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

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); dialog?.querySelector<HTMLElement>('textarea, input, select')?.focus(); return () => dialog?.close(); }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}><header><h2 id="dialog-title" className="card-title">{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X /></button></header>{children}</dialog>;
}
