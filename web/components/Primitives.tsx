import { useEffect, useRef, type ReactNode } from 'react';
import { Check, Info, X } from 'lucide-react';

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) { return <div className={`notice ${error ? 'error' : ''}`} role={error ? 'alert' : 'status'}><Info /><div>{children}</div></div>; }
export function Steps({ current }: { current: number }) { return <ol className="setup-steps" aria-label="Profile setup">{['Import CV', 'Review AI profile', 'Shape your search'].map((label, index) => <li key={label} className={index === current ? 'current' : index < current ? 'complete' : ''} aria-current={index === current ? 'step' : undefined}><span className="step-circle">{index < current ? <Check /> : index + 1}</span><span>{label}</span></li>)}</ol>; }
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); dialog?.querySelector<HTMLElement>('textarea, input, select')?.focus(); return () => dialog?.close(); }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}><header><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X /></button></header>{children}</dialog>;
}
