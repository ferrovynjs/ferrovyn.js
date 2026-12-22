import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { reconnectDelay } from '../src/backoff.js';

describe('reconnect backoff', () => {
  test('doubles from 1s, caps at 30s, and jitters between 50% and 100%', () => {
    assert.equal(reconnectDelay(1, 1), 1000);
    assert.equal(reconnectDelay(2, 1), 2000);
    assert.equal(reconnectDelay(30, 1), 30000);
    assert.equal(reconnectDelay(1, 0), 500);
  });
});
