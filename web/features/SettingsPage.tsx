import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, LoaderCircle, LockKeyhole, PenLine, RefreshCw, Send, UserCheck } from 'lucide-react';
import type { WorkspaceController } from '../useWorkspace.ts';
import { api } from '../api.ts';
import { scoutShares } from '../jobs.ts';
import type { UpdateController } from '../useUpdates.ts';
import { UpdateCard } from '../components/UpdateCard.tsx';
import { AiModels } from '../components/AiModels.tsx';
import { JobSettings } from '../components/JobSettings.tsx';
import { Notice, PageIntro } from '../components/Primitives.tsx';
import type { JobsController } from '../useJobs.ts';
import type { AiModelsView } from '../../src/jobs/types.ts';

export function SettingsPage({ controller, updates, jobs }: { controller: WorkspaceController; updates: UpdateController; jobs: JobsController }) {
  const { workspace, busy, perform, refresh, setError } = controller;
  const [aiModels, setAiModels] = useState<AiModelsView>();
  const [loadingModels, setLoadingModels] = useState(false);
  const [model, setModel] = useState(workspace?.connection.model ?? '');
  const [connecting, setConnecting] = useState(false);
  const [modelError, setModelError] = useState('');
  const models = aiModels?.catalog ?? [], savedModel = workspace?.connection.model ?? '';
  const connected = !!workspace?.connection.connected;
  // Counts attempts and remembers how many sign-ins had finished before, so "Start again" and reconnecting both wait correctly.
  const [attempt, setAttempt] = useState({ number: 0, signIns: 0 });
  const signIns = workspace?.connection.signIns ?? 0;
  useEffect(() => { setModel(workspace?.connection.model ?? ''); }, [workspace?.connection.model]);
  useEffect(() => {
    if (!connected) { setAiModels(undefined); return; }
    const controller = new AbortController();
    setLoadingModels(true); setModelError('');
    api<AiModelsView>('/ai-models', { signal: controller.signal }).then(data => { setAiModels(data); setModelError(data.problem ?? ''); setModel(previous => previous || data.catalog[0]?.slug || ''); }).catch(error => { if (!controller.signal.aborted) setModelError(error.message); }).finally(() => { if (!controller.signal.aborted) setLoadingModels(false); });
    return () => controller.abort();
  }, [connected, signIns]);
  useEffect(() => {
    if (!connecting) return;
    const poll = window.setInterval(() => { void refresh().then(data => { if (data.connection.signIns > attempt.signIns) setConnecting(false); }).catch(() => {}); }, 2000);
    const timeout = window.setTimeout(() => setConnecting(false), 300_000);
    return () => { window.clearInterval(poll); window.clearTimeout(timeout); };
  }, [connecting, attempt, refresh]);
  const connect = async () => {
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    let before = signIns;
    const success = await perform(async () => {
      before = (await refresh()).connection.signIns;
      const { url } = await api<{ url: string }>('/auth/start', { method: 'POST' });
      if (popup) popup.location.href = url; else window.location.href = url;
    });
    if (!success) popup?.close(); else { setAttempt(previous => ({ number: previous.number + 1, signIns: before })); setConnecting(true); }
  };
  return <div className="page"><PageIntro title="Settings">Your ChatGPT account, the job search, updates and your data.</PageIntro>{controller.error ? <Notice tone="error">{controller.error}</Notice> : null}
    <section className="settings-row"><div><h2 className="card-title">ChatGPT account</h2><p>Karva runs on your own ChatGPT plan.</p><a className="link" href="https://chatgpt.com/#settings" target="_blank" rel="noreferrer">Manage plan and usage<ArrowUpRight /></a></div>
      <div className="card"><p className="state"><span className={`status-dot ${connected ? 'connected' : ''}`} />{connected ? `Connected${workspace?.connection.email ? ` as ${workspace.connection.email}` : ''}` : 'Not connected'}</p>
        <p className="helper">{connecting ? 'Finish signing in in your browser. This page updates by itself. If you closed that page, start again.' : connected ? 'Reconnect if ChatGPT asks you to sign in again.' : 'You sign in in your browser. Karva never sees your password.'}</p>
        <button className={`button ${connected || connecting ? 'secondary' : 'primary'}`} data-oai-siwc-button disabled={busy} onClick={() => { void connect(); }}>{connecting ? <LoaderCircle className="spin" /> : connected ? <RefreshCw /> : <ArrowUpRight />}{connecting ? 'Start again' : connected ? 'Reconnect ChatGPT' : 'Continue with ChatGPT'}</button></div></section>
    <section className="settings-row"><div><h2 className="card-title">Main model</h2><p>Karva uses it when a part below has no model of its own, or when that model is not available.</p></div>
      <div className="card"><div className="field"><label htmlFor="model-select">Model</label><div className="select"><select id="model-select" value={model} disabled={!connected || loadingModels || busy} onChange={event => setModel(event.target.value)}>{models.length ? <>{model && !models.some(item => item.slug === model) ? <option value={model}>{model} (not available)</option> : null}{models.map(item => <option key={item.slug} value={item.slug}>{item.name}</option>)}</> : <option value={model}>{loadingModels ? 'Loading models…' : model || 'Connect ChatGPT first'}</option>}</select><ChevronDown /></div></div>
        {modelError ? <Notice tone="error">{modelError}</Notice> : null}<p className="helper">Each analysis, job check, Scout search and document uses your plan’s allowance. Karva never switches to paid usage.</p>
        <button className="button secondary" disabled={busy || !model || !models.length || model === workspace?.connection.model} onClick={() => { setError(''); void perform(() => api('/model', { method: 'POST', body: { model } })); }}>{model && model === workspace?.connection.model ? <><Check />Model saved</> : 'Save model'}</button></div></section>
    <section className="settings-row"><div><h2 className="card-title">AI models</h2><p>Each part of Karva can use its own model and think for a shorter or longer time.</p></div><AiModels view={aiModels} main={savedModel} disabled={!connected} jobs={jobs} onSaved={setAiModels} /></section>
    <JobSettings jobs={jobs} />
    <section className="settings-row"><div><h2 className="card-title">Updates</h2><p>New versions of Karva come from its GitHub page.</p></div><UpdateCard updates={updates} /></section>
    <section className="settings-row"><div><h2 className="card-title">Your data</h2><p>What Karva keeps and what it shares.</p></div>
      <div className="card">{[
        { icon: LockKeyhole, title: 'Stored on this computer', text: 'Karva keeps your CV, profile, jobs and documents here.' },
        { icon: Send, title: 'Sent to your ChatGPT account', text: `ChatGPT gets the text of your CV when you start an analysis and when Karva writes documents. To check a job, it gets the posting and your accepted facts, without your name and contact data. ${scoutShares}` },
        { icon: Check, title: 'You approve every fact', text: 'Job checks and documents are based on the facts you accepted.' },
        { icon: UserCheck, title: 'You send every application', text: 'Karva never applies for you and never writes to a company.' },
        { icon: PenLine, title: 'Your old cover letter is only a style guide', text: 'Karva never takes facts about you from it.' },
      ].map(({ icon: Icon, title, text }) => <div className="note" key={title}><span className="tile"><Icon /></span><div><h3>{title}</h3><p>{text}</p></div></div>)}</div></section>
  </div>;
}
