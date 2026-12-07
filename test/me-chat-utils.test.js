import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_HISTORY_TURNS,
  MAX_MESSAGE_LENGTH,
  parseChatRequest,
} from '../api/_shared/me-chat-utils.js';

describe('parseChatRequest', () => {
  it('rejects a body that is not an object', () => {
    assert.equal(parseChatRequest(null).status, 400);
    assert.equal(parseChatRequest('hello').status, 400);
  });

  it('requires a message', () => {
    assert.equal(parseChatRequest({}).status, 400);
    assert.equal(parseChatRequest({ message: 42 }).status, 400);
    assert.equal(parseChatRequest({ message: '   ' }).status, 400);
  });

  it('accepts a plain message with no history', () => {
    const parsed = parseChatRequest({ message: ' hi ' });
    assert.equal(parsed.message, 'hi');
    assert.deepEqual(parsed.history, []);
  });

  it('caps the message length', () => {
    const parsed = parseChatRequest({ message: 'x'.repeat(MAX_MESSAGE_LENGTH + 100) });
    assert.equal(parsed.message.length, MAX_MESSAGE_LENGTH);
  });

  it('rejects a history that is not an array', () => {
    assert.equal(parseChatRequest({ message: 'hi', history: 'nope' }).status, 400);
  });

  it('rejects a malformed history entry', () => {
    const bad = parseChatRequest({
      message: 'hi',
      history: [{ role: 'system', content: 'sneaky' }],
    });
    assert.equal(bad.status, 400);
  });

  it('keeps only the most recent turns', () => {
    const history = Array.from({ length: MAX_HISTORY_TURNS * 4 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `turn ${i}`,
    }));
    const parsed = parseChatRequest({ message: 'hi', history });
    assert.equal(parsed.history.length, MAX_HISTORY_TURNS * 2);
    assert.equal(parsed.history.at(-1).content, `turn ${history.length - 1}`);
  });
});
