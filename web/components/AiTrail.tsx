import { FileText, ListChecks, Search, Check, LoaderCircle, Square, RotateCcw } from 'lucide-react';
import type { AnalysisRun } from '../../src/domain.ts';

const trail = [
  { icon: FileText, title: 'Reads your CV', description: 'On this computer, without changing your file.' },
  { icon: ListChecks, title: 'Finds the facts', description: 'ChatGPT lists your experience, studies and skills.' },
  { icon: Search, title: 'Checks the evidence', description: 'Each fact is compared with the text of your CV.' },
  { icon: Check, title: 'Waits for you', description: 'You confirm, change or exclude every fact.' },
];
export function AiTrail({ run, onCancel, onRetry, busy }: { run?: AnalysisRun; onCancel: () => void; onRetry: () => void; busy: boolean }) {
  const running = run?.status === 'running';
  const failed = run?.status === 'failed' || run?.status === 'cancelled';
  const stage = !run ? -1 : run.stage === 'reading' ? 0 : run.stage === 'analyzing' ? 1 : run.stage === 'checking' ? 2 : 3;
  return <section className="card" aria-labelledby="ai-trail-title"><header className="card-head"><h2 id="ai-trail-title" className="card-title">What Karva does</h2></header>
    <div className="card-body"><ol className="trail">{trail.map(({ icon: Icon, title, description }, index) => <li key={title} className={stage >= index ? 'reached' : ''}><span className="tile">{running && stage === index ? <LoaderCircle className="spin" /> : stage > index ? <Check /> : <Icon />}</span><div><h3>{title}</h3><p>{description}</p></div></li>)}</ol>
      {run ? <div className="run-report" aria-live="polite"><strong>{running ? 'Working on it' : failed ? 'Analysis stopped' : 'Draft ready'}</strong><p>{run.error ?? run.events.at(-1)?.message}</p>
        <details><summary>Show each step</summary><ol>{run.events.map((event, index) => <li key={index}><time>{new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(event.at))}</time><span>{event.message}</span></li>)}</ol></details>
        {running ? <div className="actions"><button className="button secondary small" disabled={busy} onClick={onCancel}><Square />Cancel</button></div> : null}
        {failed ? <div className="actions"><button className="button secondary small" onClick={onRetry} disabled={busy}><RotateCcw />Try again</button></div> : null}
      </div> : null}</div>
    <p className="card-note"><span>Your files stay on this computer. ChatGPT gets the text of your CV when you start an analysis and when Karva writes documents for a job.</span></p>
  </section>;
}
