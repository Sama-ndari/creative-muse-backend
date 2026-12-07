import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  DEFAULT_PROMPT,
  MAX_PROMPT_LENGTH,
  allowedOrigins,
  applyCors,
  extractJsonObject,
  resolvePrompt,
  stripMarkdownFences,
  validatePremiumKey,
} from '../api/_shared/muse-utils.js';

/** Minimal stand-in for the Vercel response object. */
function fakeRes() {
  return {
    headers: {},
    statusCode: 0,
    ended: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      this.ended = true;
    },
  };
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

describe('resolvePrompt', () => {
  it('falls back to the default prompt when none is given', () => {
    const resolved = resolvePrompt({ method: 'POST', body: {} });
    assert.equal(resolved.prompt, DEFAULT_PROMPT);
    assert.equal(resolved.truncated, false);
  });

  it('rejects a non-string prompt', () => {
    const resolved = resolvePrompt({ method: 'POST', body: { prompt: 42 } });
    assert.equal(resolved.status, 400);
  });

  it('rejects a whitespace-only prompt', () => {
    const resolved = resolvePrompt({ method: 'POST', body: { prompt: '   ' } });
    assert.equal(resolved.status, 400);
  });

  it('flags a prompt it had to cut', () => {
    const long = 'x'.repeat(MAX_PROMPT_LENGTH + 500);
    const resolved = resolvePrompt({ method: 'POST', body: { prompt: long } });
    assert.equal(resolved.prompt.length, MAX_PROMPT_LENGTH);
    assert.equal(resolved.truncated, true);
  });

  it('leaves a prompt that fits untouched', () => {
    const resolved = resolvePrompt({ method: 'POST', body: { prompt: ' hello ' } });
    assert.equal(resolved.prompt, 'hello');
    assert.equal(resolved.truncated, false);
  });
});

describe('extractJsonObject', () => {
  it('pulls the object out of a chatty answer', () => {
    const raw = 'Sure! Here you go:\n{"fr": "salut", "en": "hi"}\nHope it helps.';
    assert.equal(extractJsonObject(raw), '{"fr": "salut", "en": "hi"}');
  });

  it('returns null when there is no object', () => {
    assert.equal(extractJsonObject('no json here'), null);
    assert.equal(extractJsonObject('} broken {'), null);
    assert.equal(extractJsonObject(undefined), null);
  });
});

describe('stripMarkdownFences', () => {
  it('removes a json fence', () => {
    assert.equal(stripMarkdownFences('```json\n{"a":1}\n```'), '{"a":1}');
  });

  it('leaves plain text alone', () => {
    assert.equal(stripMarkdownFences('plain text'), 'plain text');
  });
});

describe('applyCors', () => {
  it('echoes an allow-listed origin', () => {
    process.env.ALLOWED_ORIGINS = 'https://samandari.dev';
    const res = fakeRes();
    const result = applyCors(
      { method: 'POST', headers: { origin: 'https://samandari.dev' } },
      res,
    );
    assert.equal(result.allowed, true);
    assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://samandari.dev');
  });

  it('refuses an unknown origin and sends no allow header', () => {
    process.env.ALLOWED_ORIGINS = 'https://samandari.dev';
    const res = fakeRes();
    const result = applyCors(
      { method: 'POST', headers: { origin: 'https://evil.example' } },
      res,
    );
    assert.equal(result.allowed, false);
    assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
  });

  it('answers preflight 403 for an unknown origin', () => {
    process.env.ALLOWED_ORIGINS = 'https://samandari.dev';
    const res = fakeRes();
    const result = applyCors(
      { method: 'OPTIONS', headers: { origin: 'https://evil.example' } },
      res,
    );
    assert.equal(result.preflightHandled, true);
    assert.equal(res.statusCode, 403);
  });

  it('treats a missing origin as not allowed', () => {
    const res = fakeRes();
    const result = applyCors({ method: 'POST', headers: {} }, res);
    assert.equal(result.allowed, false);
  });

  it('falls back to the built-in origins when the env var is empty', () => {
    process.env.ALLOWED_ORIGINS = '';
    assert.ok(allowedOrigins().includes('https://samandari.dev'));
  });
});

describe('validatePremiumKey', () => {
  it('reports a server misconfiguration when no key is set', () => {
    delete process.env.PREMIUM_API_KEY;
    const result = validatePremiumKey({ headers: {} });
    assert.equal(result.status, 500);
  });

  it('rejects a missing header', () => {
    process.env.PREMIUM_API_KEY = 'expected-key';
    const result = validatePremiumKey({ headers: {} });
    assert.equal(result.status, 401);
  });

  it('rejects a wrong key of the same length', () => {
    process.env.PREMIUM_API_KEY = 'expected-key';
    const result = validatePremiumKey({ headers: { 'x-premium-key': 'wrongkey-123' } });
    assert.equal(result.status, 401);
  });

  it('accepts the right key', () => {
    process.env.PREMIUM_API_KEY = 'expected-key';
    const result = validatePremiumKey({ headers: { 'x-premium-key': 'expected-key' } });
    assert.equal(result.ok, true);
  });
});
