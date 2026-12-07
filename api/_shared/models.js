/**
 * Free OpenRouter models tried in order by `/api/get-muse`.
 *
 * Free slugs are retired without notice, and OpenRouter answers 404 for a dead
 * one instantly — so a stale list silently collapses this chain down to
 * whatever still exists, and the endpoint starts returning 503 as soon as that
 * single survivor is throttled. That is exactly what happened with the
 * previous list, where four of five ids no longer existed.
 *
 * `/api/health` compares this list to the live catalogue; check it before
 * editing. Verified 2026-12-07.
 */
export const FREE_MODELS = [
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'liquid/lfm-3-1.7b:free',
];

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/** Headers OpenRouter uses to attribute traffic to this app. */
export const OPENROUTER_HEADERS = {
  'HTTP-Referer': 'https://creative-muse-backend.vercel.app',
  'X-Title': 'Creative Muse API',
};
