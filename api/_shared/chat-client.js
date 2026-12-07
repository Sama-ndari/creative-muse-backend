import fetch from 'node-fetch';

import {
  TEMPERATURE,
  abortAfter,
  extractJsonObject,
  stripMarkdownFences,
} from './muse-utils.js';

/**
 * One chat-completion call, shared by every endpoint.
 *
 * `/api/get-muse` and `/api/get-muse-premium` used to carry their own copy of
 * this request, its retry classification and its response parsing, so a fix
 * landed in one and was forgotten in the other.
 *
 * Returns one of:
 *  - `{ ok: true, muse, model }`
 *  - `{ retry: true, status, error? }`  — worth trying another model or again
 *  - `{ retry: false, status, error }`  — the provider rejected the request
 */
export async function callChatCompletion({
  url,
  apiKey,
  model,
  prompt,
  maxTokens,
  timeoutMs,
  jsonOnly = false,
  headers = {},
}) {
  const { signal, cancel } = abortAfter(timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature: TEMPERATURE,
      }),
    });

    if (res.status === 429) return { retry: true, status: 429 };

    if (!res.ok) {
      const error = await res.text().catch(() => '');
      // 4xx other than 429 means this model will keep refusing: a retired slug
      // answers 404 instantly, and retrying it only burns the time budget.
      return { retry: res.status >= 500, status: res.status, error };
    }

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content?.trim();
    if (!raw) {
      return { retry: true, status: 200, error: 'Empty response from model' };
    }

    const muse = normalizeContent(raw, jsonOnly);
    if (!muse) {
      return { retry: true, status: 200, error: 'No JSON object in response' };
    }

    return { ok: true, muse, model };
  } finally {
    cancel();
  }
}

/** Unwrap fenced output and, when JSON was requested, keep only the object. */
function normalizeContent(raw, jsonOnly) {
  const unfenced = stripMarkdownFences(raw);
  if (!jsonOnly) return unfenced;
  return extractJsonObject(unfenced);
}

/** True when the client asked for a JSON-only answer. */
export function wantsJsonOnly(req) {
  return req.body?.format === 'json';
}
