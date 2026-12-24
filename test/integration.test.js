import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../index.js';

function localUrl() {
  const url = process.env.FERROVYN_URL ?? '';
  return /^(wss?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/i.test(url) ? url : '';
}

const token = process.env.FERROVYN_BOT_TOKEN ?? process.env.FERROVYN_TOKEN ?? '';
const url = localUrl();
const skip = !url || !token
  ? 'no local Ferrovyn server (set FERROVYN_URL to localhost and FERROVYN_BOT_TOKEN)'
  : false;

describe('local Ferrovyn server', () => {
  test('logs in and emits ready', { skip }, async () => {
    const client = new Client({
      keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-live-')), 'bot-keys.json'),
      url,
      reconnect: false,
    });
    try {
      await client.login(token);
      assert.equal(client.user.bot, true);
      assert.equal(typeof client.user.id, 'string');
      assert.equal(String(client).includes(token), false);
    } finally {
      client.destroy();
    }
  });
});
