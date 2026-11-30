/** Browser helper: one request, parsed JSON, and the server's `error` message on failure. */
export async function requestJson<T>(input: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(input, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: unknown };
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : fallback);
  return data;
}

export const jsonRequest = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const errorMessage = (err: unknown, fallback: string): string =>
  err instanceof Error ? err.message : fallback;
