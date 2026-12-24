import { useState } from 'react';
import { Check, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import type { JobDetail, KeywordCheck } from '../../src/jobs/types.ts';
import { api } from '../api.ts';
import { checkResult, counted, keywordChange, keywordGroups, pdfPages } from '../jobs.ts';
import type { JobsController } from '../useJobs.ts';
import { focusSoon, Notice } from './Primitives.tsx';

/** What the posting asks for and the CV says, in plain counts. Karva never gives a score here. */
export function CvCheck({ detail, jobs, working }: { detail: JobDetail; jobs: JobsController; working: boolean }) {
  const { job, facts, check, draft } = detail, name = `check:${job.id}`, [asked, setAsked] = useState(false);
  if (!check) return null;
  const checking = working || jobs.busy(name), error = jobs.error(name) || (asked && !checking ? job.matchError : '');
  const { unproven, worth, onlyIfTrue, translated, found } = keywordGroups(check.keywords), added = found.filter(keyword => keywordChange(keyword)).length;
  const lang = job.match?.postingLanguage === 'German' ? 'de' : undefined;
  const problems = check.layout.filter(item => !item.ok), fine = check.layout.filter(item => item.ok), pages = check.pdf ? pdfPages(check.pdf) : '';
  // Found by code, a word says nothing about how important it is.
  const notes = (keyword: KeywordCheck) => [check.from === 'match' && keyword.importance === 'must' ? 'must have' : '', keywordChange(keyword)].filter(Boolean).join(', ');
  const chips = (keywords: KeywordCheck[]) => <ul className="chips">{keywords.map((keyword, index) => <li className="tag" key={index}><span lang={lang}>{keyword.word}</span>{notes(keyword) ? <span className="caption">{notes(keyword)}</span> : null}</li>)}</ul>;
  const proof = (keyword: KeywordCheck) => { const fact = keyword.factIds.map(id => facts[id]).find(Boolean); return fact ? `Your profile: ${fact.label}${fact.value === fact.label ? '' : `, ${fact.value.length > 120 ? `${fact.value.slice(0, 120).trimEnd()}…` : fact.value}`}` : 'In your profile'; };
  const ask = () => { setAsked(true); void jobs.act(name, () => api(`/jobs/${job.id}/match`, { method: 'POST', body: {} })).then(() => focusSoon('cv-check-title')); };
  return <section className="card" aria-labelledby="cv-check-title"><header className="card-head"><div><h2 className="card-title" id="cv-check-title" tabIndex={-1}>CV check</h2><p role="status">{checkResult(check)}</p></div></header>
    <div className="card-body stack">
      {check.from === 'words' ? <Notice><p>This is a short list, made from skill words Karva knows. A job check reads the posting and gives a better one.</p>
        <button className="button secondary small" disabled={checking} onClick={ask}>{checking ? <LoaderCircle className="spin" /> : <RefreshCw />}{checking ? 'Checking…' : job.match ? 'Check again' : 'Check this job'}</button></Notice> : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      {unproven.length ? <div className="check-group"><h3>New in your CV, but not in your profile</h3><p>Keep these only if they are true. If not, take them out of the text.</p>{chips(unproven)}</div> : null}
      {worth.length ? <div className="check-group"><h3>Missing, but in your profile</h3><p>Your profile mentions these. Check the fact below each word, and add the word where it is true. {draft ? 'You can put them into the CV changes, or write a new version.' : 'Karva can use them when it writes your CV, if the fact really shows them.'}</p>
        <ul className="source-list">{worth.map((keyword, index) => <li key={index}><strong><span lang={lang}>{keyword.word}</span>{notes(keyword) ? <> <span className="caption">{notes(keyword)}</span></> : null}</strong><span>{proof(keyword)}</span></li>)}</ul></div> : null}
      {onlyIfTrue.length ? <div className="check-group"><h3>Not in your CV or your profile</h3><p>Add one only if it is true. You can add it to a fact in your <a href="#/profile">profile</a>, then Karva can use it.</p>{chips(onlyIfTrue)}</div> : null}
      {translated.length ? <div className="check-group"><h3>In your CV in another language</h3><p>Your CV already says this in another language. A program that looks for the exact word may not find it.</p>{chips(translated)}</div> : null}
      {found.length ? <div className="check-group"><details className="source-details"><summary>{unproven.length ? 'Other keywords in your CV' : 'In your CV'} ({found.length}{added ? `, ${added} new` : ''})</summary>{chips(found)}</details></div> : null}
      {check.layout.length || pages ? <div className="check-group"><h3>Can hiring software read your file?</h3>
        {check.layout.length ? <p>{problems.length ? `${counted(problems.length, 'thing')} can make it hard to read.` : 'Karva found nothing that makes it hard to read.'}</p> : null}
        {problems.length ? <ul className="trail">{problems.map(item => <li key={item.id}><span className="tile"><TriangleAlert /></span><div><h4>{item.title}</h4><p>{item.detail}</p></div></li>)}</ul> : null}
        {fine.length ? <details className="source-details"><summary>What is fine ({fine.length})</summary><ul className="check-list">{fine.map(item => <li key={item.id}><Check /><span>{item.title}</span></li>)}</ul></details> : null}
        {pages ? <p>{pages}</p> : null}</div> : null}
      <p className="helper">Every company’s software works differently, so Karva gives no score.</p>
    </div></section>;
}
