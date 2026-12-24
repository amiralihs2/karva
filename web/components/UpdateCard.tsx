import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import type { UpdateController } from '../useUpdates.ts';
import { Notice } from './Primitives.tsx';

const steps = { backup: 'Backing up your data', download: 'Downloading', packages: 'Installing packages', build: 'Preparing the new version', trial: 'Testing the new version' };
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });

export function UpdateCard({ updates }: { updates: UpdateController }) {
  const { status, error, checking, check, install } = updates;
  const working = status?.state === 'installing' || status?.state === 'restarting';
  const heading = !status || checking || status.state === 'checking' ? 'Checking for updates…' : { current: 'Karva is up to date', available: 'An update is ready', installing: 'Installing the update', restarting: 'Karva is restarting', blocked: 'Updates aren’t available here', failed: 'Karva couldn’t update' }[status.state];
  return <div className="card" aria-live="polite">
    <p className="state">{working || checking ? <LoaderCircle className="spin" /> : null}{heading}</p>
    {status?.current ? <p className="helper">Your version is from {dateFormat.format(new Date(status.current.date))}.</p> : null}
    {status?.message && !working ? <Notice tone={status.state === 'blocked' ? undefined : 'error'}>{status.message}{status.detail ? <details><summary>Show details</summary><pre>{status.detail}</pre></details> : null}</Notice> : null}
    {error ? <Notice tone="error">{error}</Notice> : null}
    {status?.state === 'installing' ? <p className="helper">{status.step ? `${steps[status.step]}…` : 'Starting…'} You can leave this page, but keep Karva open.</p> : null}
    {status?.state === 'restarting' ? <p className="helper">The new version opens by itself in a moment.</p> : null}
    {status?.changes.length && !working ? <div><h3 className="caption">What’s new</h3><ul className="changes">{status.changes.map((change, index) => <li key={index}>{change}</li>)}</ul></div> : null}
    {working ? null : <div className="actions">
      {status?.state === 'available' && status.latest ? <button className="button primary" disabled={checking} onClick={() => { void install(status.latest!.commit); }}><Download />Install and restart</button> : null}
      <button className="button secondary" disabled={checking || status?.state === 'checking'} onClick={() => { void check(); }}><RefreshCw />Check for updates</button></div>}
    {status?.state === 'available' ? <p className="helper">Karva backs up your data and tests the new version first. If anything fails, it keeps the version you have.</p> : null}
  </div>;
}
