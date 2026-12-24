import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../index.js';
import { startMockGateway } from './helpers/mock-gateway.js';

describe('interactions', () => {
  test('registers commands and answers ping', async () => {
    const gw = await startMockGateway();
    const client = new Client({
      keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json'),
      url: gw.url,
      reconnect: false,
    });
    try {
      await client.login(gw.token);
      const answered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('bot did not answer')), 2000);
        client.on('interactionCreate', async (interaction) => {
          const sent = await interaction.reply('pong');
          clearTimeout(timer);
          resolve(sent.text);
        });
      });
      await client.application.commands.set([{ name: 'ping', description: 'Check that the bot is alive' }]);
      const started = Date.now();
      while (!gw.commands.length) {
        if (Date.now() - started > 1000) throw new Error('commands were not registered');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const body = Buffer.from(JSON.stringify({
        text: '/ping',
        ts: Date.now(),
        command: { bot: gw.botId, name: 'ping', args: {} },
      }));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', body, gw.recipients()));
      assert.equal(await answered, 'pong');
      const start = Date.now();
      let envelope = null;
      while (!envelope) {
        try { envelope = gw.lastBotEnvelope(); }
        catch {
          if (Date.now() - start > 1000) throw new Error('pong was not sent');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      const plain = JSON.parse(Buffer.from(gw.person.open(1001, 'msg:42', envelope, client.identity.signPk())).toString('utf8'));
      assert.equal(plain.text, 'pong');
      assert.ok(plain.reply);
    } finally {
      client.destroy();
      await gw.close();
    }
  });
});
