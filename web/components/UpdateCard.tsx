import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import type { UpdateController } from '../useUpdates.ts';
import { focusSoon, Notice } from './Primitives.tsx';

const steps = { backup: 'Backing up your data', download: 'Downloading', packages: 'Installing packages', build: 'Preparing the new version', trial: 'Testing the new version' };
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

export function UpdateCard({ updates }: { updates: UpdateController }) {
  const { status, error, checking, replaced, working, check, install } = updates;
  if (replaced) return <div className="card"><p className="state">Karva has restarted</p><p className="helper">Continue in the new Karva window, or open the new link Karva printed.</p></div>;
  // Undoing failed: checking again would only hide what happened.
  const stuck = status?.state === 'failed';
  const heading = !status || checking || status.state === 'checking' ? 'Checking for updates…' : { current: 'Karva is up to date', available: 'An update is ready', installing: 'Installing the update', restarting: 'Karva is restarting', blocked: 'Karva can’t update itself here', unreachable: 'Karva couldn’t check for updates', failed: 'Karva needs help' }[status.state];
  return <div className="card" aria-live="polite">
    <p className="state" id="update-state" tabIndex={-1}>{working || checking ? <LoaderCircle className="spin" /> : null}{heading}</p>
    {status?.current ? <p className="helper">Your version is from {dateFormat.format(new Date(status.current.date))}.</p> : null}
    {status?.message && !working ? <Notice tone={stuck || status.detail ? 'error' : undefined}>{status.message}{status.detail ? <details><summary>Show details</summary><pre>{status.detail}</pre></details> : null}</Notice> : null}
    {error ? <Notice tone="error">{error}</Notice> : null}
    {status?.state === 'installing' ? <p className="helper">{status.step ? `${steps[status.step]}…` : 'Starting…'} Keep Karva open. You can continue when it has restarted.</p> : null}
    {status?.state === 'restarting' ? <p className="helper">The new version opens by itself in a moment.</p> : null}
    {status?.changes.length && !working ? <div><h3 className="caption">What’s new</h3><ul className="changes">{status.changes.map((change, index) => <li key={index}>{change}</li>)}</ul></div> : null}
    {working || stuck ? null : <div className="actions">
      {status?.state === 'available' && status.latest ? <button className="button primary" disabled={checking} onClick={() => { void install(status.latest!.commit).then(() => focusSoon('update-state')); }}><Download />Install and restart</button> : null}
      <button className="button secondary" disabled={checking || status?.state === 'checking'} onClick={() => { void check(); }}><RefreshCw />Check for updates</button></div>}
    {status?.state === 'available' ? <p className="helper">Karva backs up your data and tests the new version first. If anything fails, it keeps the version you have.</p> : null}
  </div>;
}
