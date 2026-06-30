/**
 * Tiny in-memory TTL cache.
 *
 * Why it matters for an x402 service: an agent paid you for the *answer*, not for
 * a fresh upstream round-trip every time. Caching cheap-to-vary data (prices, gas)
 * for a few seconds keeps you under free-tier rate limits and makes each paid call
 * pure profit instead of an upstream cost.
 */

type Entry<T> = { value: T; expiresAt: number };

const store = new Map<string, Entry<unknown>>();

/**
 * Return the cached value for `key`, or compute it with `producer`, cache it for
 * `ttlMs`, and return it. Concurrent callers for the same key share one fetch.
 */
const inflight = new Map<string, Promise<unknown>>();

export async function cached<T>(
  key: string,
  ttlMs: number,
  producer: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value as T;
  }

  const existing = inflight.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const p = (async () => {
    try {
      const value = await producer();
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, p);
  return p as Promise<T>;
}
