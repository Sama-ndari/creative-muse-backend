import { timingSafeEqual } from 'crypto';

export const MAX_PROMPT_LENGTH = 8000;
/// Answer cap for the free tier only — the paid endpoints carry their own.
///
/// Nothing is billed for these tokens, so the limit exists to keep a single
/// generation inside the per-model timeout, not to save money.
export const MAX_TOKENS = Number(process.env.FREE_MAX_TOKENS ?? 2000);
export const TEMPERATURE = 0.7;
export const PREMIUM_KEY_HEADER = 'x-premium-key';

/** Seconds a throttled or exhausted caller should wait before trying again. */
export const RETRY_AFTER_SECONDS = 20;

const CORS_ALLOW_HEADERS = 'Content-Type, X-Premium-Key';
const CORS_ALLOW_METHODS = 'POST, OPTIONS';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://samandari.dev',
  'https://www.samandari.dev',
];

/** Browser origins allowed to call the public chat endpoint. */
export function allowedOrigins() {
  const configured = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;
}

/**
 * Set CORS headers for an allow-listed browser origin and handle preflight.
 *
 * Returns `{ preflightHandled, allowed, origin }`. `allowed` is false for a
 * request carrying no `Origin` header or one that is not on the list; the
 * caller decides whether that is fatal.
 */
export function applyCors(req, res) {
  const origin = req.headers.origin;
  const allowed =
    typeof origin === 'string' && allowedOrigins().includes(origin);

  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
  res.setHeader('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);

  if (req.method === 'OPTIONS') {
    res.status(allowed ? 204 : 403).end();
    return { preflightHandled: true, allowed, origin };
  }

  return { preflightHandled: false, allowed, origin };
}

export const DEFAULT_PROMPT =
  'Generate a single, short, and profound creative idea. ' +
  'It could be a poetic thought, a melody idea, a visual prompt for an artist, ' +
  'or a unique story concept. Make it intriguing and concise.';

/**
 * Abort a fetch after [ms].
 *
 * The caller must invoke `cancel()` once the request settles: a pending timer
 * keeps a serverless function's event loop awake long after it has answered.
 */
export function abortAfter(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

/** Pause execution for the given duration in milliseconds. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Strip markdown code fences from model output. */
export function stripMarkdownFences(content) {
  return content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
}

/**
 * Extract the outermost JSON object from a model answer, or null.
 *
 * Models routinely wrap requested JSON in a sentence. Every client was
 * re-implementing this slice, and the ones that did not simply failed.
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  return text.slice(start, end + 1);
}

/**
 * Resolve the prompt from the POST body, falling back to [DEFAULT_PROMPT].
 *
 * Returns `{ prompt, truncated }` or `{ error, status }`. `truncated` travels
 * back to the caller: cutting a prompt in silence makes the model answer on
 * half a context while the client believes it sent everything.
 */
export function resolvePrompt(req, maxLength = MAX_PROMPT_LENGTH) {
  const raw = req.body?.prompt;

  if (raw === undefined || raw === null) {
    return { prompt: DEFAULT_PROMPT, truncated: false };
  }

  if (typeof raw !== 'string') {
    return { error: 'prompt must be a string', status: 400 };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: 'prompt cannot be empty', status: 400 };
  }

  return {
    prompt: trimmed.slice(0, maxLength),
    truncated: trimmed.length > maxLength,
  };
}

function isValidSecret(provided, expected) {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(providedBuffer, expectedBuffer);
}

/**
 * Validate the premium API key sent in the request header.
 * Returns `{ ok: true }` or `{ error, status, log? }`.
 */
export function validatePremiumKey(req) {
  const expectedKey = process.env.PREMIUM_API_KEY;
  if (!expectedKey) {
    return {
      error: 'Server misconfiguration',
      status: 500,
      log: 'PREMIUM_API_KEY is not set',
    };
  }

  const providedKey = req.headers[PREMIUM_KEY_HEADER];
  if (!providedKey || typeof providedKey !== 'string') {
    return { error: 'Missing X-Premium-Key header', status: 401 };
  }

  if (!isValidSecret(providedKey, expectedKey)) {
    return { error: 'Invalid premium key', status: 401 };
  }

  return { ok: true };
}
