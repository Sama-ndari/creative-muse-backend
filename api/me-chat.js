import fetch from 'node-fetch';

import {
  RETRY_AFTER_SECONDS,
  abortAfter,
  applyCors,
} from './_shared/muse-utils.js';
import { enforceRateLimit } from './_shared/rate-limit.js';
import {
  CHAT_MAX_TOKENS,
  CHAT_MODEL,
  OPENAI_URL,
  buildSystemPrompt,
  parseChatRequest,
} from './_shared/me-chat-utils.js';

export const config = {
  api: { bodyParser: true },
  maxDuration: 60,
};

const FETCH_TIMEOUT_MS = 45_000;

// The portfolio runs this in a browser, so it cannot hold a secret: the key it
// used to send was readable in the page source, and the same key also unlocked
// the paid endpoint. An origin check plus a per-IP quota is what actually
// protects a public chat.
const RATE_LIMIT = { bucket: 'me-chat', limit: 6, windowSeconds: 60 };

// Second line of defence. Without a shared store each serverless instance
// counts on its own, so this bounds what one warm instance can spend in a day
// rather than stopping a distributed abuser outright.
const DAILY_LIMIT = { bucket: 'me-chat-day', limit: 150, windowSeconds: 86_400 };

async function callOpenAI(messages, apiKey) {
  const { signal, cancel } = abortAfter(FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(OPENAI_URL, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        messages,
        max_tokens: CHAT_MAX_TOKENS,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error(`[me-chat] OpenAI error ${res.status}: ${text}`);
      return { error: 'AI provider returned an error', status: 502 };
    }

    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content?.trim();

    if (!reply) {
      return { error: 'Empty response from model', status: 502 };
    }

    return { reply };
  } finally {
    cancel();
  }
}

export default async function handler(req, res) {
  const cors = applyCors(req, res);
  if (cors.preflightHandled) {
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!cors.allowed) {
    console.error(`[me-chat] rejected origin: ${cors.origin ?? 'none'}`);
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (await enforceRateLimit(req, res, RATE_LIMIT)) return;
  if (await enforceRateLimit(req, res, DAILY_LIMIT)) return;

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error('[me-chat] OPENAI_API_KEY is not set');
    return res.status(500).json({ error: 'Server misconfiguration' });
  }

  const parsed = parseChatRequest(req.body);
  if (parsed.error) {
    return res.status(parsed.status).json({ error: parsed.error });
  }

  const { message, history } = parsed;
  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    ...history,
    { role: 'user', content: message },
  ];

  const result = await callOpenAI(messages, apiKey);

  if (result.error) {
    if (result.status >= 500) {
      res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
    }
    return res.status(result.status).json({ error: result.error });
  }

  return res.status(200).json({
    reply: result.reply,
    model: CHAT_MODEL,
  });
}
