export async function api<T>(path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: options?.method ?? 'GET', credentials: 'same-origin', signal: options?.signal,
    ...(options?.body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'This action could not finish. Please try again.'), { status: response.status });
  return data as T;
}

/** Fetched first, so the page can show that it takes a while and why it failed. The server keeps the finished file, so the normal link then gets it at once, under its name. No blob address: the window of an older Karva.app opens one instead of saving it. */
export async function saveFile(path: string) {
  const failed = 'The file could not be made. Please try again.';
  const response = await fetch(`/api${path}`, { credentials: 'same-origin' }).catch(() => { throw new Error('Karva does not answer. Check that it is still open, then try again.'); });
  if (!response.ok) throw new Error((await response.json().catch(() => undefined))?.error ?? failed);
  await response.arrayBuffer().catch(() => { throw new Error(failed); });
  const link = document.createElement('a');
  link.href = `/api${path}`; link.download = '';
  document.body.append(link); link.click(); link.remove();
}
