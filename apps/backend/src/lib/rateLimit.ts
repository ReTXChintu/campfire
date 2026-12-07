import type { Request, RequestHandler } from "express";

/**
 * Attempt limits for the sign-in routes, kept in memory (one backend process; a restart forgets
 * them, which is fine for a limit measured in minutes). Each limiter counts hits per key in a
 * sliding window and answers 429 with Retry-After once a key is over. RATE_LIMITS=off turns them
 * all off: a test hook (the smoke tests sign many accounts up from one address), never set in prod.
 */
type Limit = { max: number; windowMs: number };

const stores: Map<string, number[]>[] = [];

// Old keys are swept so a flood of different addresses can't grow the maps for ever.
setInterval(() => {
  const now = Date.now();
  for (const store of stores) {
    for (const [key, hits] of store) {
      if (hits.length === 0 || hits[hits.length - 1] < now - 60 * 60_000) store.delete(key);
    }
  }
}, 10 * 60_000).unref();

export function clientAddress(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

/** Counts a hit for `key` and says how long to wait (ms) when it's over the limit, else 0. */
function makeCounter({ max, windowMs }: Limit) {
  const store = new Map<string, number[]>();
  stores.push(store);
  return (key: string): number => {
    const now = Date.now();
    const hits = (store.get(key) ?? []).filter((at) => at > now - windowMs);
    if (hits.length >= max) {
      store.set(key, hits);
      return hits[0] + windowMs - now;
    }
    hits.push(now);
    store.set(key, hits);
    return 0;
  };
}

/**
 * Limits a route per caller address and, when the body names an email, per email too (so one
 * address can't hammer many accounts, and many addresses can't hammer one).
 */
export function limitAttempts(options: { perAddress: Limit; perEmail?: Limit; what: string }): RequestHandler {
  const byAddress = makeCounter(options.perAddress);
  const byEmail = options.perEmail ? makeCounter(options.perEmail) : null;
  return (req, res, next) => {
    if (/^(0|off|false|no)$/i.test(process.env.RATE_LIMITS ?? "")) {
      next();
      return;
    }
    const email = typeof (req.body as { email?: unknown } | undefined)?.email === "string"
      ? ((req.body as { email: string }).email).trim().toLowerCase().slice(0, 200)
      : null;
    const wait = Math.max(byAddress(clientAddress(req)), byEmail && email ? byEmail(email) : 0);
    if (wait > 0) {
      const minutes = Math.max(1, Math.ceil(wait / 60_000));
      res.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
      res.status(429).json({
        error: `Too many ${options.what}. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      });
      return;
    }
    next();
  };
}
