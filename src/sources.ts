export type SourceResult = {
  source: string;
  status: 'http-verified' | 'needs-credentials' | 'unresolved-access' | 'failed';
  count?: number; sampleFields?: string[]; httpStatus?: number; note: string;
};

export async function probeSources(transport: typeof fetch = fetch): Promise<SourceResult[]> {
  const results: SourceResult[] = [];
  async function check(source: string, url: URL, collection: string) {
    try {
      const response = await transport(url, {
        headers: { accept: 'application/json', 'user-agent': 'JobApplicationAgent-Phase0/0.0.0' },
        signal: AbortSignal.timeout(20_000), redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        results.push({ source, status: 'failed', httpStatus: response.status, note: 'Endpoint did not return success; no retries or alternate endpoints attempted.' });
        return;
      }
      const json = await response.json() as Record<string, unknown>;
      const rows = json[collection];
      if (!Array.isArray(rows)) {
        results.push({ source, status: 'failed', note: `Unexpected response: ${collection} is not an array.` });
        return;
      }
      results.push({
        source, status: 'http-verified', count: rows.length,
        sampleFields: rows[0] && typeof rows[0] === 'object' ? Object.keys(rows[0]).sort() : [],
        note: 'One public API page returned the expected collection. This checks connectivity/schema only, not completeness, current vacancies or permission for every use.',
      });
    } catch {
      results.push({ source, status: 'failed', note: 'Network, timeout or JSON parsing failure. Request details and any credentials were omitted.' });
    }
  }
  await check('Arbeitnow', new URL('https://www.arbeitnow.com/api/job-board-api?page=1'), 'data');
  await check('Himalayas', new URL('https://himalayas.app/jobs/api?limit=1'), 'jobs');
  const appId = process.env.JOB_AGENT_ADZUNA_APP_ID;
  const appKey = process.env.JOB_AGENT_ADZUNA_APP_KEY;
  if (appId && appKey) {
    const url = new URL('https://api.adzuna.com/v1/api/jobs/de/search/1');
    url.search = new URLSearchParams({ app_id: appId, app_key: appKey, results_per_page: '1', 'content-type': 'application/json' }).toString();
    await check('Adzuna', url, 'results');
  } else results.push({ source: 'Adzuna', status: 'needs-credentials', note: 'Germany API requires this installation’s app ID and key. No developer/shared key is used.' });
  for (const source of ['Bundesagentur für Arbeit', 'LinkedIn Jobs', 'LinkedIn Posts']) {
    results.push({ source, status: 'unresolved-access', note: 'No supported automatic discovery path has been verified. No logged-in automation or unofficial scraping endpoint was called; full-V1 source gate remains open.' });
  }
  return results;
}
