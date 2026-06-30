/**
 * Thin fetch helpers with timeout + clear errors, so provider code stays readable
 * and a slow upstream can never hang a paid request forever.
 */

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status: number = 502,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

const DEFAULT_TIMEOUT_MS = 8000;

async function withTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new UpstreamError(`Upstream timed out after ${timeoutMs}ms: ${url}`, 504);
    }
    throw new UpstreamError(`Upstream request failed: ${url}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

export async function getJson<T>(
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<T> {
  const res = await withTimeout(
    url,
    { headers: { accept: "application/json", ...opts.headers } },
    opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new UpstreamError(`Upstream ${res.status} for ${url}`, res.status === 429 ? 429 : 502);
  }
  return (await res.json()) as T;
}

export async function rpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const res = await withTimeout(
    rpcUrl,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    },
    timeoutMs,
  );
  if (!res.ok) {
    throw new UpstreamError(`RPC ${res.status} for ${method}`, 502);
  }
  const json = (await res.json()) as { result?: T; error?: { message: string } };
  if (json.error) {
    throw new UpstreamError(`RPC error for ${method}: ${json.error.message}`, 502);
  }
  return json.result as T;
}
