import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../index.js';
import { startMockGateway } from './helpers/mock-gateway.js';

function keysPath() {
  return join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json');
}

describe('Client', () => {
  test('logs in, emits ready, and never exposes the token or http_token', async () => {
    const gw = await startMockGateway();
    const client = await Client.connect({
      token: gw.token,
      keysPath: keysPath(),
      url: gw.url,
      reconnect: false,
    });
    try {
      assert.equal(client.me.username, 'pingbot');
      assert.equal(String(client.me.id), String(gw.botId));
      const seen = [];
      client.on('raw', (ev) => seen.push(ev));
      const dumped = `${client}${JSON.stringify(client)}${JSON.stringify(client.me)}`;
      assert.equal(dumped.includes(gw.token), false);
      assert.equal(dumped.includes('secret-http-token-value'), false);
    } finally {
      client.close();
      await gw.close();
    }
  });

  test('decrypts a channel message and sends an encrypted reply a person can open', async () => {
    const gw = await startMockGateway();
    const client = await Client.connect({
      token: gw.token,
      keysPath: keysPath(),
      url: gw.url,
      reconnect: false,
    });
    try {
      const incoming = new Promise((resolve) => client.on('message', resolve));
      const body = Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() }));
      const envelope = gw.person.seal(1001, 'msg:42', body, gw.recipients());
      await gw.sendFromPerson(envelope);
      const event = await incoming;
      assert.equal(event.message.text, 'hello bot');
      assert.equal(event.message.channelId, '42');

      await client.reply(event.message, 'hi alice');
      const start = Date.now();
      let opened = null;
      while (!opened) {
        const page = await client.fetchHistory('42');
        opened = page.messages.find((m) => m.text === 'hi alice') ?? null;
        if (!opened && Date.now() - start > 2000) throw new Error('reply not stored');
        if (!opened) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(opened.text, 'hi alice');
      const botEnvelope = gw.lastBotEnvelope();
      const botSignPk = Buffer.from(client.identity.signPk());
      const personPlain = JSON.parse(Buffer.from(gw.person.open(1001, 'msg:42', botEnvelope, botSignPk)).toString('utf8'));
      assert.equal(personPlain.text, 'hi alice');
    } finally {
      client.close();
      await gw.close();
    }
  });

  test('registers slash commands and emits a command event', async () => {
    const gw = await startMockGateway();
    const client = await Client.connect({
      token: gw.token,
      keysPath: keysPath(),
      url: gw.url,
      reconnect: false,
    });
    try {
      await client.setCommands([{ name: 'ping', description: 'Check that the bot is alive' }]);
      const registeredAt = Date.now();
      while (!gw.commands.length) {
        if (Date.now() - registeredAt > 1000) throw new Error('commands were not registered');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(gw.commands[0].name, 'ping');
      const commandWait = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('command event missing')), 2000);
        client.on('command', (event) => {
          clearTimeout(timer);
          resolve(event);
        });
      });
      const body = Buffer.from(JSON.stringify({
        text: '/ping',
        ts: Date.now(),
        command: { bot: gw.botId, name: 'ping', args: {} },
      }));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', body, gw.recipients()));
      const event = await commandWait;
      assert.equal(event.command.name, 'ping');
      await client.respond(event.command, 'pong');
    } finally {
      client.close();
      await gw.close();
    }
  });

  test('fails clearly when the server enables MLS', async () => {
    const { WebSocketServer } = await import('ws');
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve) => wss.on('listening', resolve));
    wss.on('connection', (socket) => {
      socket.send(JSON.stringify({ t: 'challenge', nonce: 'n', server_name: 'mock', protocol: 3 }));
      socket.on('message', () => {
        socket.send(JSON.stringify({
          t: 'auth_ok',
          mls_enabled: true,
          me: { id: 1, username: 'b', display_name: 'b', sign_pk: '', dh_pk: '', key_sig: '', bot: true },
          servers: [],
          dms: [],
          relationships: [],
          http_token: 'x',
        }));
      });
    });
    const { port } = wss.address();
    await assert.rejects(
      () => Client.connect({
        token: '1.test-secret-value',
        keysPath: keysPath(),
        url: `ws://127.0.0.1:${port}/ws`,
        reconnect: false,
      }),
      (err) => {
        assert.match(err.message, /MLS/);
        return true;
      },
    );
    await new Promise((resolve) => wss.close(resolve));
  });
});
