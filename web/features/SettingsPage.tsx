import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, LoaderCircle, LockKeyhole, RefreshCw } from 'lucide-react';
import type { WorkspaceController } from '../useWorkspace.ts';
import { api } from '../api.ts';
import { Notice } from '../components/Primitives.tsx';

type Model = { slug: string; display_name: string };
export function SettingsPage({ controller }: { controller: WorkspaceController }) {
  const { workspace, busy, perform, refresh, setError } = controller;
  const [models, setModels] = useState<Model[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [model, setModel] = useState(workspace?.connection.model ?? '');
  const [connecting, setConnecting] = useState(false);
  const [modelError, setModelError] = useState('');
  const connected = !!workspace?.connection.connected;
  useEffect(() => { setModel(workspace?.connection.model ?? ''); }, [workspace?.connection.model]);
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    setLoadingModels(true); setModelError('');
    api<Model[]>('/models', { signal: controller.signal }).then(data => { setModels(data); setModel(previous => previous || data[0]?.slug || ''); }).catch(error => { if (!controller.signal.aborted) setModelError(error.message); }).finally(() => { if (!controller.signal.aborted) setLoadingModels(false); });
    return () => controller.abort();
  }, [connected]);
  useEffect(() => {
    if (!connecting) return;
    const poll = window.setInterval(() => { void refresh().then(data => { if (data.connection.connected) setConnecting(false); }).catch(() => {}); }, 2000);
    const timeout = window.setTimeout(() => setConnecting(false), 300_000);
    return () => { window.clearInterval(poll); window.clearTimeout(timeout); };
  }, [connecting, refresh]);
  const connect = async () => {
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    const success = await perform(async () => {
      const { url } = await api<{ url: string }>('/auth/start', { method: 'POST' });
      if (popup) popup.location.href = url; else window.location.href = url;
    });
    if (!success) popup?.close(); else setConnecting(true);
  };
  return <><header className="page-heading"><h1>Settings</h1><p>Your account. Your AI. Your local workspace.</p></header>{controller.error ? <Notice error>{controller.error}</Notice> : null}
    <div className="settings-section"><div className="settings-description"><h2>ChatGPT connection</h2><p>Use your own ChatGPT plan for profile analysis and future application drafts.</p><a className="text-link" href="https://chatgpt.com/#settings" target="_blank" rel="noreferrer">Manage access and usage in ChatGPT<ArrowUpRight /></a></div>
      <section className="panel settings-panel"><div className="section-heading"><h3>{connected ? 'Your account is connected' : 'Connect your ChatGPT plan'}</h3><span className={`state-label ${connected ? 'positive' : ''}`}><span className={`status-dot ${connected ? 'connected' : ''}`} />{connected ? 'Connected' : 'Not connected'}</span></div><p>{workspace?.connection.email ?? 'Sign in in your browser. Your password stays with ChatGPT.'}</p>{connected ? <p className="helper">ChatGPT plan usage is enabled for this installation.</p> : null}
      <button className="button secondary" data-oai-siwc-button disabled={busy || connecting} onClick={() => { void connect(); }}>{connecting ? <LoaderCircle className="spin" /> : connected ? <RefreshCw /> : <ArrowUpRight />}{connecting ? 'Complete sign-in in your browser' : connected ? 'Reconnect ChatGPT' : 'Continue with ChatGPT'}</button>
    </section></div>
    <div className="settings-section"><div className="settings-description"><h2>AI model</h2><p>Choose from the models your connected account makes available.</p></div><section className="panel settings-panel"><label className="field-label" htmlFor="model-select">Model for profile analysis</label><select id="model-select" value={model} disabled={!connected || loadingModels || busy} onChange={event => setModel(event.target.value)}>{models.length ? models.map(item => <option key={item.slug} value={item.slug}>{item.display_name || item.slug}</option>) : <option value={model}>{loadingModels ? 'Loading available models…' : model || 'Connect ChatGPT first'}</option>}</select>{modelError ? <Notice error>{modelError}</Notice> : null}<p className="helper">Requests use this account’s plan allowance. There is no automatic paid fallback.</p><button className="button primary" disabled={busy || !model || !models.length || model === workspace?.connection.model} onClick={() => { setError(''); void perform(() => api('/model', { method: 'POST', body: { model } })); }}><Check />{model && model === workspace?.connection.model ? 'Model saved' : 'Save model'}</button></section></div>
    <div className="settings-section"><div className="settings-description"><h2>Documents & privacy</h2><p>A private workspace on this computer, with a clear boundary between reference style and facts.</p></div><section className="panel settings-panel"><div className="settings-note"><LockKeyhole /><div><h3>Local by default</h3><p>Your CV, drafts and accepted profile are stored on this computer. CV text is sent to ChatGPT only when you start analysis.</p></div></div><div className="settings-note"><Check /><div><h3>You approve the facts</h3><p>AI extraction produces a draft. Accepted profiles are saved as separate versions.</p></div></div><div className="settings-note"><Check /><div><h3>Your cover-letter sample sets the voice</h3><p>Its old roles and claims are excluded from your profile. New letters will use your accepted facts and the selected position.</p></div></div></section></div>
  </>;
}
