import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TokenBucket } from '../src/ratelimit.js';

describe('bot send rate limit', () => {
  test('allows a burst of 5 then requires about a second before the next send', () => {
    const bucket = new TokenBucket(5, 1);
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) assert.equal(bucket.tryTake(t0).ok, true);
    const blocked = bucket.tryTake(t0);
    assert.equal(blocked.ok, false);
    assert.ok(blocked.waitMs >= 1000 && blocked.waitMs <= 1100);
    assert.equal(bucket.tryTake(t0 + 1000).ok, true);
    assert.equal(bucket.tryTake(t0 + 1000).ok, false);
  });
});
