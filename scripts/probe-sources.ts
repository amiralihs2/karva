import { probeSources } from '../src/sources.ts';
import { writeJson } from '../src/storage.ts';

const report = { checkedAt: new Date().toISOString(), kind: 'live-http-connectivity', sources: await probeSources() };
await writeJson('source-probe.json', report);
for (const source of report.sources) console.log(`${source.source}: ${source.status}${source.count !== undefined ? ` (${source.count} records on the sampled page)` : ''}\n  ${source.note}`);
console.log('Local report: .data/source-probe.json. Unresolved entries remain release blockers.');
if (report.sources.some(source => source.status === 'failed')) process.exitCode = 1;
