import { callChatCompletion, wantsJsonOnly } from './_shared/chat-client.js';
import { OPENAI_URL } from './_shared/me-chat-utils.js';
import {
  RETRY_AFTER_SECONDS,
  resolvePrompt,
  sleep,
  validatePremiumKey,
} from './_shared/muse-utils.js';

export const config = {
  api: { bodyParser: true },
  maxDuration: 60,
};

const DEFAULT_MODEL = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';

// The fallback list holds the cheap model only. An allowlist is what decides
// how expensive a stolen key can get, so losing the env var must not quietly
// unlock gpt-4o: widen it in the environment, deliberately.
const ALLOWED_MODELS = (process.env.OPENAI_ALLOWED_MODELS ?? 'gpt-4o-mini')
  .split(',')
  .map((model) => model.trim())
  .filter(Boolean);

// Paid models are asked for longer answers than the free ones, hence a budget
// of its own instead of shadowing the shared MAX_TOKENS.
const PREMIUM_MAX_TOKENS = Number(process.env.PREMIUM_MAX_TOKENS ?? 1200);
const FETCH_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

// Three 30s attempts plus their pauses could outrun `maxDuration`: Vercel then
// killed the function and the caller got a platform 504 instead of the error
// below. Stop before that line.
const TOTAL_BUDGET_MS = 50_000;

function resolveModel(req) {
  if (!ALLOWED_MODELS.includes(DEFAULT_MODEL)) {
    return {
      error: 'Server misconfiguration',
      status: 500,
      log: 'OPENAI_MODEL is not in OPENAI_ALLOWED_MODELS',
    };
  }

  if (req.method !== 'POST' || req.body?.model === undefined) {
    return { model: DEFAULT_MODEL };
  }

  if (typeof req.body.model !== 'string') {
    return { error: 'model must be a string', status: 400 };
  }

  const model = req.body.model.trim();
  if (!model) {
    return { error: 'model cannot be empty', status: 400 };
  }

  if (!ALLOWED_MODELS.includes(model)) {
    return {
      error: `model must be one of: ${ALLOWED_MODELS.join(', ')}`,
      status: 400,
    };
  }

  return { model };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = validatePremiumKey(req);
  if (!auth.ok) {
    if (auth.log) console.error(`[get-muse-premium] ${auth.log}`);
    return res.status(auth.status).json({ error: auth.error });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error('[get-muse-premium] OPENAI_API_KEY is not set');
    return res.status(500).json({ error: 'Server misconfiguration' });
  }

  const resolved = resolvePrompt(req);
  if (resolved.error) {
    return res.status(resolved.status).json({ error: resolved.error });
  }

  const modelResolved = resolveModel(req);
  if (modelResolved.error) {
    if (modelResolved.log) console.error(`[get-muse-premium] ${modelResolved.log}`);
    return res.status(modelResolved.status).json({ error: modelResolved.error });
  }
  const { model } = modelResolved;

  const jsonOnly = wantsJsonOnly(req);
  const deadline = Date.now() + TOTAL_BUDGET_MS;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (Date.now() >= deadline) break;

    try {
      const result = await callChatCompletion({
        url: OPENAI_URL,
        apiKey,
        model,
        prompt: resolved.prompt,
        maxTokens: PREMIUM_MAX_TOKENS,
        timeoutMs: FETCH_TIMEOUT_MS,
        jsonOnly,
      });

      if (result.ok) {
        return res.status(200).json({
          muse: result.muse,
          model: result.model,
          tier: 'premium',
          truncated: resolved.truncated,
        });
      }

      if (!result.retry) {
        console.error(
          `[get-muse-premium] ${model} failed (${result.status}): ${result.error}`,
        );
        return res.status(502).json({ error: 'AI provider returned an error' });
      }

      console.error(`[get-muse-premium] ${model} → ${result.status}, retrying`);
    } catch (err) {
      const reason = err.name === 'AbortError' ? 'timed out' : err.message;
      console.error(`[get-muse-premium] ${model} ${reason}`);
    }

    if (attempt < MAX_RETRIES && Date.now() + RETRY_DELAY_MS < deadline) {
      await sleep(RETRY_DELAY_MS);
      continue;
    }
    break;
  }

  res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
  return res.status(503).json({
    error: 'Premium AI service is temporarily unavailable. Please retry shortly.',
    retryAfter: RETRY_AFTER_SECONDS,
  });
}
