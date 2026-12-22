import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Redactor } from '../src/redact.js';
import { FerrovynError, errorFromLogin } from '../src/errors.js';

describe('secret redaction', () => {
  test('scrubs the bot token and its secret half from error text', () => {
    const token = '123.c2VjcmV0LXNlY3JldC1zZWNyZXQ=';
    const redactor = new Redactor(token);
    const text = redactor.text(`bad ${token} and c2VjcmV0LXNlY3JldC1zZWNyZXQ=`);
    assert.equal(text.includes('c2VjcmV0LXNlY3JldC1zZWNyZXQ='), false);
    assert.equal(text.includes(token), false);
  });

  test('login errors never echo the token', () => {
    const err = errorFromLogin('Invalid bot token 1.supersecretvalue', new Redactor('1.supersecretvalue'));
    assert.equal(err.kind, 'auth');
    assert.equal(err.message.includes('supersecretvalue'), false);
    assert.ok(err instanceof FerrovynError);
  });
});
