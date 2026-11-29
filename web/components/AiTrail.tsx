import { FileText, ListChecks, Search, Check, LockKeyhole, LoaderCircle, Square, RotateCcw } from 'lucide-react';
import type { AnalysisRun } from '../../src/domain.ts';

const trail = [
  { icon: FileText, title: 'Read your experience', description: 'Extract and structure the key information in your CV.' },
  { icon: ListChecks, title: 'Connect facts to evidence', description: 'Link each insight to a source you can check.' },
  { icon: Search, title: 'Suggest suitable roles', description: 'Find search directions and explain how they fit.' },
  { icon: Check, title: 'Wait for your review', description: 'You decide what to keep, change or leave out.' },
];
export function AiTrail({ run, onCancel, onRetry, busy }: { run?: AnalysisRun; onCancel: () => void; onRetry: () => void; busy: boolean }) {
  const running = run?.status === 'running';
  const failed = run?.status === 'failed' || run?.status === 'cancelled';
  const stage = !run ? -1 : run.stage === 'reading' ? 0 : run.stage === 'analyzing' ? 1 : run.stage === 'checking' ? 2 : 3;
  return <section className="panel ai-panel" aria-labelledby="ai-trail-title"><h2 id="ai-trail-title">Your AI, with a clear trail</h2>
    <ol className={`evidence-trail ${running ? 'is-running' : ''}`}>{trail.map(({ icon: Icon, title, description }, index) => <li key={title} className={`${stage >= index ? 'reached' : ''} ${running && stage === index ? 'working' : ''}`}><span className="trail-mark">{running && stage === index ? <LoaderCircle className="spin" /> : stage > index ? <Check /> : <Icon />}</span><div><h3>{title}</h3><p>{description}</p></div></li>)}</ol>
    {run ? <div className="run-report" aria-live="polite"><div className="section-heading"><h3>{running ? 'AI is working' : failed ? 'Analysis paused' : 'Draft ready'}</h3>{running ? <button className="text-button" disabled={busy} onClick={onCancel}><Square />Cancel</button> : null}</div><p>{run.error ?? run.events.at(-1)?.message}</p>
      <details><summary>View activity</summary><ol className="activity-log">{run.events.map((event, index) => <li key={index}><time>{new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(event.at))}</time><span>{event.message}</span></li>)}</ol></details>
      {failed ? <button className="button secondary" onClick={onRetry} disabled={busy}><RotateCcw />Try again</button> : null}
    </div> : null}
    <div className="privacy-note"><LockKeyhole /><div><h3>Your ChatGPT plan</h3><p>Documents stay on this computer. CV text is sent to ChatGPT when you start analysis.</p></div></div>
  </section>;
}
