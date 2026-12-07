import { callChatCompletion, wantsJsonOnly } from './_shared/chat-client.js';
import {
  FREE_MODELS,
  OPENROUTER_HEADERS,
  OPENROUTER_URL,
} from './_shared/models.js';
import {
  MAX_TOKENS,
  RETRY_AFTER_SECONDS,
  resolvePrompt,
  sleep,
} from './_shared/muse-utils.js';
import { enforceRateLimit } from './_shared/rate-limit.js';

export const config = {
  api: { bodyParser: true },
  maxDuration: 60,
};

// A 2000-token answer on a free model takes noticeably longer to generate
// than a short one; too tight a timeout would abort completions that were
// about to land and send the chain hunting for another model.
const FETCH_TIMEOUT_MS = 18_000;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;

// Velora and Console ship to users, so they cannot hold a secret and this
// endpoint stays open. A per-IP quota is what keeps a stranger from draining
// the free OpenRouter allowance everyone shares.
const RATE_LIMIT = { bucket: 'get-muse', limit: 20, windowSeconds: 60 };

// Every model timing out would outlast both the Vercel function limit and the
// caller's own timeout. Give up while the client is still listening: Velora
// and Console abandon at 30 s, so this stays below it.
const TOTAL_BUDGET_MS = 26_000;

async function tryAllModels({ prompt, apiKey, jsonOnly, deadline }) {
  for (const model of FREE_MODELS) {
    if (Date.now() >= deadline) {
      console.error('[get-muse] time budget spent, stopping');
      return null;
    }

    try {
      const result = await callChatCompletion({
        url: OPENROUTER_URL,
        apiKey,
        model,
        prompt,
        maxTokens: MAX_TOKENS,
        timeoutMs: FETCH_TIMEOUT_MS,
        jsonOnly,
        headers: OPENROUTER_HEADERS,
      });

      if (result.ok) return result;

      const detail = result.error ? `: ${result.error.slice(0, 200)}` : '';
      console.error(`[get-muse] ${model} → ${result.status}${detail}`);
    } catch (err) {
      const reason = err.name === 'AbortError' ? 'timed out' : err.message;
      console.error(`[get-muse] ${model} ${reason}`);
    }
  }

  return null;
}

export default async function handler(req, res) {
  // GET used to fall back to the default prompt, which let any crawler spend
  // the AI allowance just by loading a URL.
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (await enforceRateLimit(req, res, RATE_LIMIT)) return;

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.error('[get-muse] OPENROUTER_API_KEY is not set');
    return res.status(500).json({ error: 'Server misconfiguration' });
  }

  const resolved = resolvePrompt(req);
  if (resolved.error) {
    return res.status(resolved.status).json({ error: resolved.error });
  }

  const jsonOnly = wantsJsonOnly(req);
  const deadline = Date.now() + TOTAL_BUDGET_MS;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const result = await tryAllModels({
      prompt: resolved.prompt,
      apiKey,
      jsonOnly,
      deadline,
    });

    if (result?.ok) {
      return res.status(200).json({
        muse: result.muse,
        model: result.model,
        truncated: resolved.truncated,
      });
    }

    if (attempt < MAX_RETRIES && Date.now() + RETRY_DELAY_MS < deadline) {
      console.error(`[get-muse] attempt ${attempt}/${MAX_RETRIES} failed, retrying`);
      await sleep(RETRY_DELAY_MS);
      continue;
    }
    break;
  }

  res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
  return res.status(503).json({
    error: 'All AI models are temporarily unavailable. Please retry shortly.',
    retryAfter: RETRY_AFTER_SECONDS,
  });
}
