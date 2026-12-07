import fetch from 'node-fetch';

import {
  FREE_MODELS,
  OPENROUTER_MODELS_URL,
} from './_shared/models.js';
import { abortAfter } from './_shared/muse-utils.js';

export const config = {
  api: { bodyParser: false },
  maxDuration: 30,
};

const FETCH_TIMEOUT_MS = 8_000;

/**
 * Report whether every configured free model still exists upstream.
 *
 * OpenRouter retires free slugs without notice and answers 404 for a dead one,
 * which silently shrinks the fallback chain until a single throttled model is
 * all that is left — the endpoint then returns 503 and nothing says why. The
 * catalogue is public, so this check costs no AI quota and can be wired to an
 * uptime monitor.
 */
export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const catalogue = await fetchCatalogue();

  if (catalogue.error) {
    return res.status(503).json({
      ok: false,
      error: catalogue.error,
      configured: FREE_MODELS.length,
    });
  }

  const models = FREE_MODELS.map((id) => ({
    id,
    alive: catalogue.ids.has(id),
  }));
  const alive = models.filter((model) => model.alive).length;
  const ok = alive === models.length;

  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(ok ? 200 : 503).json({
    ok,
    alive,
    configured: models.length,
    keys: {
      openrouter: Boolean(process.env.OPENROUTER_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
      premium: Boolean(process.env.PREMIUM_API_KEY),
    },
    models,
  });
}

async function fetchCatalogue() {
  const { signal, cancel } = abortAfter(FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(OPENROUTER_MODELS_URL, { signal });
    if (!res.ok) {
      return { error: `OpenRouter catalogue responded ${res.status}` };
    }

    const data = await res.json();
    const ids = new Set((data?.data ?? []).map((model) => model.id));
    if (ids.size === 0) {
      return { error: 'OpenRouter catalogue came back empty' };
    }

    return { ids };
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timed out' : err.message;
    return { error: `OpenRouter catalogue ${reason}` };
  } finally {
    cancel();
  }
}
