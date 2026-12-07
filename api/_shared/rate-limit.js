import fetch from 'node-fetch';

/**
 * Per-IP request throttling for endpoints no client can authenticate against.
 *
 * Velora and Console ship their APK to users and the portfolio runs in a
 * browser, so neither can hold a secret: a quota per caller is the only thing
 * standing between a stranger and the AI bill.
 *
 * Backed by Upstash Redis when `UPSTASH_REDIS_REST_URL` and
 * `UPSTASH_REDIS_REST_TOKEN` are set. Without them it degrades to a counter
 * local to one serverless instance — enough to stop a loop in a browser tab,
 * not a distributed abuser. See README.
 */

const UPSTASH_URL = () => process.env.UPSTASH_REDIS_REST_URL?.trim() ?? '';
const UPSTASH_TOKEN = () => process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? '';

/** True when a shared store backs the counters. */
export function isDistributed() {
  return Boolean(UPSTASH_URL() && UPSTASH_TOKEN());
}

/** Caller address, as forwarded by Vercel's proxy. */
export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

const memoryCounters = new Map();

function hitMemory(key, windowSeconds) {
  const now = Date.now();
  const existing = memoryCounters.get(key);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowSeconds * 1000;
    memoryCounters.set(key, { count: 1, resetAt });
    return { count: 1, resetAt };
  }

  existing.count += 1;
  return existing;
}

/** Drop expired buckets so a long-lived instance does not grow forever. */
function sweepMemory() {
  const now = Date.now();
  for (const [key, value] of memoryCounters) {
    if (value.resetAt <= now) memoryCounters.delete(key);
  }
}

async function upstashPipeline(commands) {
  const res = await fetch(`${UPSTASH_URL()}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${UPSTASH_TOKEN()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
  });

  if (!res.ok) {
    throw new Error(`Upstash responded ${res.status}`);
  }

  return res.json();
}

async function hitUpstash(key, windowSeconds) {
  const results = await upstashPipeline([
    ['INCR', key],
    ['EXPIRE', key, String(windowSeconds), 'NX'],
  ]);
  const count = Number(results?.[0]?.result ?? 0);
  return { count, resetAt: Date.now() + windowSeconds * 1000 };
}

/**
 * Count one request against `bucket` for this caller.
 *
 * Returns `{ allowed, count, limit, remaining, retryAfterSeconds }`. A store
 * failure never blocks a legitimate request: the call is allowed and the
 * reason is logged.
 */
export async function hitRateLimit(req, { bucket, limit, windowSeconds }) {
  const ip = clientIp(req);
  const window = Math.floor(Date.now() / (windowSeconds * 1000));
  const key = `ratelimit:${bucket}:${ip}:${window}`;

  let state;
  try {
    state = isDistributed()
      ? await hitUpstash(key, windowSeconds)
      : hitMemory(key, windowSeconds);
  } catch (err) {
    console.error(`[rate-limit] store unavailable for ${bucket}:`, err.message);
    return { allowed: true, count: 0, limit, remaining: limit, retryAfterSeconds: 0 };
  }

  if (!isDistributed()) sweepMemory();

  const remaining = Math.max(0, limit - state.count);
  return {
    allowed: state.count <= limit,
    count: state.count,
    limit,
    remaining,
    retryAfterSeconds: Math.max(1, Math.ceil((state.resetAt - Date.now()) / 1000)),
  };
}

/**
 * Report the tightest quota seen so far on this response.
 *
 * An endpoint may stack several windows — a per-minute and a per-day one.
 * Writing the headers unconditionally let the later, roomier window overwrite
 * the stricter one, so a caller one request away from a 429 was told it had
 * 148 left.
 */
function publishQuotaHeaders(res, result) {
  const previous = Number(res.getHeader?.('X-RateLimit-Remaining'));
  if (Number.isFinite(previous) && previous <= result.remaining) return;

  res.setHeader('X-RateLimit-Limit', String(result.limit));
  res.setHeader('X-RateLimit-Remaining', String(result.remaining));
}

/**
 * Apply `hitRateLimit` and answer 429 when the caller is over quota.
 * Returns true when the request was answered and the handler must stop.
 */
export async function enforceRateLimit(req, res, options) {
  const result = await hitRateLimit(req, options);

  publishQuotaHeaders(res, result);

  if (result.allowed) return false;

  console.error(
    `[rate-limit] ${options.bucket} over quota for ${clientIp(req)} (${result.count}/${result.limit})`,
  );
  res.setHeader('Retry-After', String(result.retryAfterSeconds));
  res.status(429).json({
    error: 'Too many requests. Please slow down.',
    retryAfter: result.retryAfterSeconds,
  });
  return true;
}
