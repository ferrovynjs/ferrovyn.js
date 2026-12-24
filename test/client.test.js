import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityType, Client } from '../index.js';
import { startMockGateway } from './helpers/mock-gateway.js';

function keysPath() {
  return join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json');
}

describe('Client', () => {
  test('rejects intents and presence', () => {
    assert.throws(() => new Client({ keysPath: keysPath(), intents: [] }), /intents/);
    assert.throws(() => new Client({ keysPath: keysPath(), presence: {} }), /presence/);
  });

  test('login resolves with the bot user and hides the token', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      const ready = new Promise((resolve) => client.once('ready', resolve));
      await client.login(gw.token);
      assert.equal(await ready, client);
      assert.equal(client.user.username, 'pingbot');
      assert.equal(`${client}${JSON.stringify(client)}`.includes(gw.token), false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('login with a bad token rejects without the token in the error', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    const bad = `${gw.botId}.wrong-secret-value`;
    try {
      await assert.rejects(() => client.login(bad), (err) => {
        assert.equal(String(err.message).includes(bad), false);
        assert.equal(String(err).includes('wrong-secret-value'), false);
        return true;
      });
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('destroy before login stops the client', async () => {
    const client = new Client({ keysPath: keysPath() });
    let stops = 0;
    client.on('stopped', () => { stops += 1; });
    const waiting = client.nextEvent();
    client.destroy();
    client.destroy();
    assert.equal(stops, 1);
    assert.equal((await waiting).type, 'stopped');
    assert.equal(await client.nextEvent(), null);
  });

  test('destroy works after login fails before connecting', async () => {
    const badToken = new Client({ keysPath: keysPath() });
    await assert.rejects(() => badToken.login('nope'), /bot token/);
    badToken.destroy();

    const badKeys = new Client({ keysPath: tmpdir(), url: 'ws://127.0.0.1:1/ws' });
    await assert.rejects(() => badKeys.login('1.test-secret-value'));
    badKeys.destroy();
  });

  test('login after destroy rejects without connecting', async () => {
    const gw = await startMockGateway();
    const fresh = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    const used = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await used.login(gw.token);
      for (const client of [fresh, used]) {
        client.destroy();
        let ready = false;
        client.on('ready', () => { ready = true; });
        await assert.rejects(() => client.login(gw.token), (err) => {
          assert.equal(err.kind, 'closed');
          assert.match(err.message, /new Client/);
          return true;
        });
        assert.equal(ready, false);
      }
    } finally {
      for (const client of [fresh, used]) {
        client.ws?.close();
        clearInterval(client._tick);
      }
      await gw.close();
    }
  });

  test('messageCreate reply resolves to the sent message', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.on('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      assert.equal(message.text, 'hello bot');
      const sent = await message.reply('hi alice');
      assert.equal(sent.text, 'hi alice');
      assert.equal(typeof sent.id, 'string');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('edit delete react and typing', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      const sent = await message.reply('hi alice');
      const updated = new Promise((resolve) => client.once('messageUpdate', (oldMessage, newMessage) => resolve({ oldMessage, newMessage })));
      const edited = await sent.edit('hi again');
      assert.equal(edited.text, 'hi again');
      const update = await updated;
      assert.equal(update.newMessage.text, 'hi again');
      const added = new Promise((resolve) => client.once('messageReactionAdd', resolve));
      await message.react('👋');
      await added;
      const removed = new Promise((resolve) => client.once('messageReactionRemove', resolve));
      const reaction = message.reactions.find((item) => item.emoji === '👋');
      await reaction.users.remove();
      await removed;
      const typing = new Promise((resolve) => client.once('typingStart', resolve));
      await message.channel.sendTyping();
      gw.emitTyping();
      await typing;
      const deleted = new Promise((resolve) => client.once('messageDelete', resolve));
      await sent.delete();
      const gone = await deleted;
      assert.equal(gone.id, sent.id);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('edit of someone elses message fails locally', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      await assert.rejects(() => message.edit('nope'), /own message|did not send|cannot edit/i);
      assert.equal(gw.frames.some((frame) => frame.t === 'edit_message'), false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('delete of an unseen message still emits ids', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const deleted = new Promise((resolve) => client.once('messageDelete', resolve));
      gw.emitDelete('42', '999');
      const message = await deleted;
      assert.equal(message.id, '999');
      assert.equal(message.channelId, '42');
      assert.equal(message.text, '');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('interaction reply answers ping', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      await client.application.commands.set([{
        name: 'ping',
        description: 'Check that the bot is alive',
        options: [
          { name: 'note', description: 'A note', kind: 'string', required: false },
          { name: 'count', description: 'A count', kind: 'integer', required: false },
          { name: 'loud', description: 'Loud', kind: 'boolean', required: false },
          { name: 'who', description: 'Who', kind: 'user', required: false },
        ],
      }]);
      let sawMessage = false;
      client.on('messageCreate', () => { sawMessage = true; });
      const answered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('interaction was not answered')), 2000);
        client.on('interactionCreate', async (interaction) => {
          try {
            assert.equal(interaction.commandName, 'ping');
            assert.equal(interaction.options.getString('note'), 'hello');
            assert.equal(interaction.options.getInteger('count'), 3);
            assert.equal(interaction.options.getBoolean('loud'), true);
            assert.equal(interaction.options.getUser('who'), '1001');
            const sent = await interaction.reply('pong');
            clearTimeout(timer);
            resolve(sent.text);
          } catch (err) {
            clearTimeout(timer);
            reject(err);
          }
        });
      });
      const body = Buffer.from(JSON.stringify({
        text: '/ping',
        ts: Date.now(),
        command: { bot: gw.botId, name: 'ping', args: { note: 'hello', count: 3, loud: true, who: '1001' } },
      }));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', body, gw.recipients()));
      assert.equal(await answered, 'pong');
      assert.equal(sawMessage, false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('setActivity sends playing and rejects bad streaming', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      await client.user.setActivity('Ferrovyn', { type: ActivityType.Playing });
      const sentAt = Date.now();
      while (gw.lastActivity()?.name !== 'Ferrovyn') {
        if (Date.now() - sentAt > 1000) throw new Error('activity was not sent');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(gw.lastActivity().name, 'Ferrovyn');
      await assert.rejects(() => client.user.setActivity('Live', { type: ActivityType.Streaming }), /https/);
      assert.equal(gw.frames.some((frame) => frame.t === 'set_activity' && frame.activity?.type === 'streaming'), false);
      await client.user.setActivity(null);
      const clearedAt = Date.now();
      while (gw.lastActivity() !== null) {
        if (Date.now() - clearedAt > 1000) throw new Error('activity was not cleared');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(gw.lastActivity(), null);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('logs in, emits ready, and never exposes the token or http_token', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      assert.equal(client.user.username, 'pingbot');
      assert.equal(String(client.user.id), String(gw.botId));
      const seen = [];
      client.on('raw', (ev) => seen.push(ev));
      const dumped = `${client}${JSON.stringify(client)}${JSON.stringify(client.user)}`;
      assert.equal(dumped.includes(gw.token), false);
      assert.equal(dumped.includes('secret-http-token-value'), false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('decrypts a channel message and sends an encrypted reply a person can open', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    await client.login(gw.token);
    try {
      const incoming = new Promise((resolve) => client.on('messageCreate', resolve));
      const body = Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() }));
      const envelope = gw.person.seal(1001, 'msg:42', body, gw.recipients());
      await gw.sendFromPerson(envelope);
      const event = await incoming;
      assert.equal(event.text, 'hello bot');
      assert.equal(event.channelId, '42');

      await event.reply('hi alice');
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
      client.destroy();
      await gw.close();
    }
  });

  test('registers slash commands and emits interactionCreate', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      await client.application.commands.set([{ name: 'ping', description: 'Check that the bot is alive' }]);
      const registeredAt = Date.now();
      while (!gw.commands.length) {
        if (Date.now() - registeredAt > 1000) throw new Error('commands were not registered');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(gw.commands[0].name, 'ping');
      const commandWait = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('interaction missing')), 2000);
        client.on('interactionCreate', (interaction) => {
          clearTimeout(timer);
          resolve(interaction);
        });
      });
      const body = Buffer.from(JSON.stringify({
        text: '/ping',
        ts: Date.now(),
        command: { bot: gw.botId, name: 'ping', args: {} },
      }));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', body, gw.recipients()));
      const interaction = await commandWait;
      assert.equal(interaction.commandName, 'ping');
      await interaction.reply('pong');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('messageCreate fires once with the message', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const seen = [];
      client.on('messageCreate', (message) => seen.push(message));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const started = Date.now();
      while (!seen.length) {
        if (Date.now() - started > 1000) throw new Error('messageCreate missing');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(seen.length, 1);
      assert.equal(seen[0].text, 'hello bot');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('a failed reply does not reject later', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    const late = [];
    const onLate = (err) => late.push(err);
    process.on('unhandledRejection', onLate);
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      await assert.rejects(() => message.reply(''), /empty/i);
      await new Promise((resolve) => setTimeout(resolve, 15500));
      assert.equal(late.length, 0);
    } finally {
      process.off('unhandledRejection', onLate);
      client.destroy();
      await gw.close();
    }
  });

  test('history does not finish a reply still waiting for its echo', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      const first = await message.reply('first');
      gw.delayEcho(80);
      const pending = message.reply('second');
      await client.fetchHistory('42');
      const second = await pending;
      assert.equal(second.text, 'second');
      assert.notEqual(second.id, first.id);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('two edits both resolve to their own text', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      const sent = await message.reply('hi');
      const [one, two] = await Promise.all([sent.edit('one'), sent.edit('two')]);
      assert.equal(one.text, 'one');
      assert.equal(two.text, 'two');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('server sync updates the server cache', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      assert.equal(client.servers.get('9').name, 'Lab');
      gw.emitServerSync({
        id: 9,
        name: 'Lab renamed',
        owner_id: 1001,
        everyone: 37870727,
        roles: [],
        channels: [{ id: 42, server_id: 9, name: 'general', kind: 'text', position: 0, overrides: [] }],
        members: [],
        voice: [],
      });
      const started = Date.now();
      while (client.servers.get('9')?.name !== 'Lab renamed') {
        if (Date.now() - started > 1000) throw new Error('server cache stayed stale');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(client.servers.get('9').name, 'Lab renamed');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('edit rejects text over the limit before sending', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
      const message = await incoming;
      const sent = await message.reply('hi');
      await assert.rejects(() => sent.edit('x'.repeat(10001)), /limited/i);
      assert.equal(gw.frames.some((frame) => frame.t === 'edit_message'), false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('gateway errors emit error without the token', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const heard = new Promise((resolve) => client.once('error', resolve));
      gw.emitError(`nope ${gw.token}`);
      const err = await heard;
      assert.equal(String(err.message ?? err).includes(gw.token), false);
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('nextEvent returns a slash command interaction', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const body = Buffer.from(JSON.stringify({
        text: '/ping',
        ts: Date.now(),
        command: { bot: gw.botId, name: 'ping', args: {} },
      }));
      await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', body, gw.recipients()));
      let event = null;
      const started = Date.now();
      while (Date.now() - started < 1000) {
        const next = await Promise.race([
          client.nextEvent(),
          new Promise((resolve) => setTimeout(() => resolve(null), 50)),
        ]);
        if (next?.commandName === 'ping') {
          event = next;
          break;
        }
      }
      assert.equal(event?.commandName, 'ping');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('send carries a request id and voice join returns the media session', async () => {
    const gw = await startMockGateway();
    const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
    try {
      await client.login(gw.token);
      const channel = client.servers.get('9').channels[0];
      await channel.send('with rid');
      assert.equal(gw.frames.some((frame) => frame.t === 'send_message' && typeof frame.rid === 'string'), true);
      const joined = await client.voice.join(42);
      assert.equal(joined.channelId, '42');
      assert.equal(joined.livekit.token, 'lk-token');
      await client.voice.leave();
      assert.equal(gw.frames.some((frame) => frame.t === 'leave_voice'), true);
    } finally {
      client.destroy();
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
      () => new Client({
        keysPath: keysPath(),
        url: `ws://127.0.0.1:${port}/ws`,
        reconnect: false,
      }).login('1.test-secret-value'),
      (err) => {
        assert.match(err.message, /MLS/);
        return true;
      },
    );
    await new Promise((resolve) => wss.close(resolve));
  });
});
