import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  clientIp,
  enforceRateLimit,
  isDistributed,
} from '../api/_shared/rate-limit.js';

function fakeRes() {
  return {
    headers: {},
    statusCode: 0,
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    getHeader(name) {
      return this.headers[name];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function fakeReq(ip) {
  return { headers: { 'x-forwarded-for': ip }, socket: {} };
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

describe('clientIp', () => {
  it('takes the first hop of x-forwarded-for', () => {
    assert.equal(clientIp(fakeReq('1.2.3.4, 10.0.0.1')), '1.2.3.4');
  });

  it('falls back when the header is absent', () => {
    assert.equal(clientIp({ headers: {}, socket: {} }), 'unknown');
  });
});

describe('isDistributed', () => {
  it('is false without Upstash credentials', () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    assert.equal(isDistributed(), false);
  });
});

describe('enforceRateLimit', () => {
  it('lets a caller through up to the limit, then answers 429', async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    const options = { bucket: 'test-allow', limit: 3, windowSeconds: 60 };
    const ip = `10.0.0.${Math.floor(Math.random() * 1000)}`;

    for (let i = 0; i < 3; i++) {
      const res = fakeRes();
      const blocked = await enforceRateLimit(fakeReq(ip), res, options);
      assert.equal(blocked, false, `request ${i + 1} should pass`);
    }

    const res = fakeRes();
    const blocked = await enforceRateLimit(fakeReq(ip), res, options);
    assert.equal(blocked, true);
    assert.equal(res.statusCode, 429);
    assert.ok(Number(res.headers['Retry-After']) > 0);
  });

  it('counts each caller separately', async () => {
    const options = { bucket: 'test-isolation', limit: 1, windowSeconds: 60 };

    const first = fakeRes();
    assert.equal(await enforceRateLimit(fakeReq('10.1.1.1'), first, options), false);

    const other = fakeRes();
    assert.equal(await enforceRateLimit(fakeReq('10.1.1.2'), other, options), false);

    const again = fakeRes();
    assert.equal(await enforceRateLimit(fakeReq('10.1.1.1'), again, options), true);
  });

  it('reports the tightest window when several are stacked', async () => {
    const res = fakeRes();
    const req = fakeReq('10.3.3.3');

    await enforceRateLimit(req, res, {
      bucket: 'test-minute',
      limit: 6,
      windowSeconds: 60,
    });
    await enforceRateLimit(req, res, {
      bucket: 'test-day',
      limit: 150,
      windowSeconds: 86_400,
    });

    // The roomy daily window must not hide the minute window's 5 left.
    assert.equal(res.headers['X-RateLimit-Limit'], '6');
    assert.equal(res.headers['X-RateLimit-Remaining'], '5');
  });

  it('publishes the remaining quota', async () => {
    const options = { bucket: 'test-headers', limit: 5, windowSeconds: 60 };
    const res = fakeRes();
    await enforceRateLimit(fakeReq('10.2.2.2'), res, options);
    assert.equal(res.headers['X-RateLimit-Limit'], '5');
    assert.equal(res.headers['X-RateLimit-Remaining'], '4');
  });
});
