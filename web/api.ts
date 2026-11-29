export async function api<T>(path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: options?.method ?? 'GET', credentials: 'same-origin', signal: options?.signal,
    ...(options?.body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'This action could not finish. Please try again.');
  return data as T;
}
