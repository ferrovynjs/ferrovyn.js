import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, DEFAULT_URL } from '../src/config.js';
import { FerrovynError } from '../src/errors.js';

describe('config', () => {
  test('fills hosted defaults and keeps the token out of inspect output', () => {
    const cfg = parseConfig({ token: '12.abc', keysPath: 'bot-keys.json' });
    assert.equal(cfg.url, DEFAULT_URL);
    assert.equal(cfg.waitOnRateLimit, true);
    assert.equal(cfg.receiveOwnMessages, false);
    assert.equal(cfg.reconnect.enabled, true);
    assert.equal(cfg.pinsPath, 'bot-keys.pins.json');
    const dumped = JSON.stringify(cfg) + String(cfg) + (cfg[Symbol.for('nodejs.util.inspect.custom')]?.(2, {}) ?? '');
    assert.equal(dumped.includes('12.abc'), false);
  });

  test('rejects a token that is not bot-id.secret', () => {
    assert.throws(() => parseConfig({ token: 'nope', keysPath: 'k.json' }), (err) => {
      assert.ok(err instanceof FerrovynError);
      assert.equal(err.kind, 'invalid_argument');
      return true;
    });
  });
});
