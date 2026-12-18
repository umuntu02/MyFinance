import { mcpRateLimitPerMinute } from "./config";

// Simple sliding-window limit per OAuth access (user + client), in memory.
// Enough for one server instance (the app runs as one container); behind
// several instances each would count on its own.

const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

/**
 * Records `weight` calls (a JSON-RPC batch counts each message); returns the
 * seconds to wait when that would go over the limit, else 0. A batch larger
 * than the whole limit is always refused (Infinity).
 */
export function rateLimit(key: string, now = Date.now(), limit = mcpRateLimitPerMinute(), weight = 1): number {
  if (weight > limit) return Infinity;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length + weight > limit) {
    hits.set(key, recent);
    const freeAt = recent[recent.length + weight - limit - 1] ?? recent[0];
    return Math.max(1, Math.ceil((freeAt + WINDOW_MS - now) / 1000));
  }
  for (let i = 0; i < weight; i++) recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, list] of hits) if (list.every((t) => now - t >= WINDOW_MS)) hits.delete(k);
  }
  return 0;
}

/** Test helper: forget every counter. */
export function resetRateLimits() {
  hits.clear();
}
