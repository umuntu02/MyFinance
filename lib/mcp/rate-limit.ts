import { mcpRateLimitPerMinute } from "./config";

// Simple sliding-window limit per OAuth access (user + client), in memory.
// Enough for one server instance (the app runs as one container); behind
// several instances each would count on its own.

const WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

/** Records a request; returns the seconds to wait when over the limit, else 0. */
export function rateLimit(key: string, now = Date.now(), limit = mcpRateLimitPerMinute()): number {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000));
  }
  recent.push(now);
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
