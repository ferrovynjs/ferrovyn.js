import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../index.js';
import { Identity } from '../src/crypto.js';
import { startMockGateway } from './helpers/mock-gateway.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fails instead of hanging when a call never settles.
function within(promise, ms = 2000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function personMessage(gw, id, body, channelId = 42) {
  const envelope = gw.person.seal(1001, `msg:${channelId}`, Buffer.from(body), gw.recipients());
  return { id, channel_id: channelId, sender_id: 1001, created: Date.now(), edited: null, envelope, reactions: [] };
}

async function withBot(run, options = {}) {
  const gw = await startMockGateway();
  const client = new Client({
    keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json'),
    url: gw.url,
    reconnect: false,
    ...options,
  });
  try {
    await client.login(gw.token);
    await run(client, gw, client.servers.get('9').channels[0]);
  } finally {
    client.destroy();
    await gw.close();
  }
}

describe('requests and events', { concurrency: true }, () => {
  test('a server error does not throw when nothing listens for error', () => withBot(async (client) => {
    const frame = JSON.stringify({ t: 'error', message: 'refused', code: 30001 });
    assert.doesNotThrow(() => client._onSocketData(frame));
    const heard = [];
    client.on('error', (err) => heard.push(err.message));
    client._onSocketData(frame);
    assert.deepEqual(heard, ['refused']);
  }));

  test('a refused send rejects with the server error', () => withBot(async (client, gw, channel) => {
    gw.refuseNext('send_message');
    await assert.rejects(within(channel.send('no')), /refused/);
    assert.equal((await within(channel.send('yes'))).text, 'yes');
  }));

  test('overlapping sends each resolve to their own message', () => withBot(async (client, gw, channel) => {
    client._uploadFile = async () => {
      await wait(150);
      return { id: 1, name: 'a', mime: 'text/plain', size: 1, chunks: 1 };
    };
    const [slow, fast] = await within(Promise.all([
      channel.send({ text: 'slow', files: [{ name: 'a', data: Buffer.from('a') }] }),
      channel.send('fast'),
    ]));
    assert.equal(slow.text, 'slow');
    assert.equal(fast.text, 'fast');
  }));

  test('a burst that waits on the rate limit past 15 seconds still resolves', () => withBot(async (client, gw, channel) => {
    const texts = Array.from({ length: 22 }, (_, i) => `m${i}`);
    const sent = await within(Promise.all(texts.map((text) => channel.send(text))), 30000);
    assert.deepEqual(sent.map((message) => message.text), texts);
  }));

  test('an edit after a refused edit resolves', () => withBot(async (client, gw, channel) => {
    const message = await channel.send('hi');
    gw.refuseNext('edit_message');
    await assert.rejects(within(message.edit('one')), /refused/);
    assert.equal((await within(message.edit('two'))).text, 'two');
  }));

  test('a voice join after a refused join resolves', () => withBot(async (client, gw) => {
    gw.refuseNext('join_voice');
    await assert.rejects(within(client.voice.join('42')), /refused/);
    assert.equal((await within(client.voice.join('42'))).channelId, '42');
  }));

  test('voice leave resolves on the ack and rejects when refused', () => withBot(async (client, gw) => {
    await within(client.voice.join('42'));
    await within(client.voice.leave());
    gw.refuseNext('leave_voice');
    await assert.rejects(within(client.voice.leave()), /refused/);
  }));

  test('destroy rejects calls still waiting for the server', () => withBot(async (client, gw, channel) => {
    const message = await channel.send('hi');
    for (const type of ['send_message', 'edit_message', 'join_voice', 'leave_voice']) gw.ignore(type);
    const calls = [channel.send('x'), message.edit('y'), client.voice.join('42'), client.voice.leave()];
    const results = Promise.allSettled(calls);
    await wait(50);
    client.destroy();
    for (const result of await within(results)) {
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.kind, 'closed');
    }
  }));

  test('a dropped connection rejects waiting voice calls', () => withBot(async (client, gw) => {
    gw.ignore('join_voice');
    const joining = assert.rejects(within(client.voice.join('42')), { kind: 'not_connected' });
    await wait(50);
    client.ws.terminate();
    await joining;
  }, { reconnect: { initialDelayMs: 100, maxDelayMs: 200 } }));

  test('raw, securityAlert, disconnected and stopped reach their listeners', () => withBot(async (client, gw) => {
    const seen = {};
    for (const name of ['raw', 'securityAlert', 'disconnected', 'stopped']) {
      client.on(name, (event) => { seen[name] ??= event; });
    }
    client._onSocketData(JSON.stringify({ t: 'something_new', value: 1 }));
    assert.equal(seen.raw.msg.t, 'something_new');
    const other = Identity.generate();
    const alice = client.session.users.get(1001).info;
    client._onSocketData(JSON.stringify({
      t: 'user_updated',
      user: { ...alice, sign_pk: other.signPkB64(), dh_pk: other.dhPkB64(), key_sig: other.keySig() },
    }));
    assert.equal(seen.securityAlert.userId, '1001');
    assert.equal(seen.securityAlert.trust, 'changed');
    client.ws.terminate();
    await wait(100);
    assert.equal(seen.disconnected.reconnecting, false);
    assert.equal(seen.stopped.error.kind, 'network');
  }));

  test('malformed message bodies do not throw', () => withBot(async (client, gw) => {
    const seen = [];
    client.on('messageCreate', (message) => seen.push(message));
    const commands = [];
    client.on('interactionCreate', (interaction) => commands.push(interaction.commandName));
    const nested = `${'{"a":'.repeat(50000)}1${'}'.repeat(50000)}`;
    const bodies = [
      'null', '"text"', '[]', '7',
      '{"text":"files","files":"x"}',
      '{"text":"file entry","files":[null]}',
      '{"text":5,"embeds":"x"}',
      '{"text":"command","command":"x"}',
      '{"text":"command bot","command":{"bot":"x","name":"ping"}}',
      `{"text":"reply","reply":${nested}}`,
      `{"text":"args","command":{"bot":${gw.botId},"name":"ping","args":${nested}}}`,
    ];
    bodies.forEach((body, i) => {
      const message = personMessage(gw, 500 + i, body);
      for (const t of ['message', 'message_updated']) {
        assert.doesNotThrow(() => client._onSocketData(JSON.stringify({ t, message })), `${t} ${body.slice(0, 60)}`);
      }
    });
    assert.deepEqual(commands, ['ping']);
    for (const message of seen) {
      assert.equal(typeof message.text, 'string');
      assert.ok(Array.isArray(message.embeds));
      assert.ok(Array.isArray(message.attachments));
    }
    client._onSocketData(JSON.stringify({ t: 'message', message: personMessage(gw, 600, '{"text":"fine"}') }));
    assert.equal(seen.at(-1).text, 'fine');
  }));

  test('a command delivered twice runs once', () => withBot(async (client, gw) => {
    const ran = [];
    client.on('interactionCreate', (interaction) => ran.push(interaction.messageId));
    const body = JSON.stringify({ text: '/ping', command: { bot: gw.botId, name: 'ping', args: {} } });
    const first = personMessage(gw, 500, body);
    const second = personMessage(gw, 501, body);
    // Reading history first must not stop a command that has not run yet.
    client._onSocketData(JSON.stringify({ t: 'history', channel_id: 42, messages: [first] }));
    for (const message of [first, first, second]) {
      client._onSocketData(JSON.stringify({ t: 'message', message }));
    }
    assert.deepEqual(ran, ['500', '501']);
  }));

  test('a bot can react and send files in a direct message', () => withBot(async (client, gw) => {
    client._uploadFile = async () => ({ id: 1, name: 'a', mime: 'text/plain', size: 1, chunks: 1 });
    const members = [1001, gw.botId].map((id) => ({ user: client.session.users.get(id).info }));
    client._onSocketData(JSON.stringify({ t: 'dm_added', dm: { channel: { id: 77 }, members } }));
    const incoming = new Promise((resolve) => client.once('messageCreate', resolve));
    client._onSocketData(JSON.stringify({ t: 'message', message: personMessage(gw, 500, '{"text":"hi"}', 77) }));
    const message = await within(incoming);
    await within(message.react('👋'));
    const sent = await within(message.channel.send({ text: 'file', files: [{ name: 'a', data: Buffer.from('a') }] }));
    assert.equal(sent.attachments.length, 1);
    await assert.rejects(within(message.delete()), /manage_messages/);
  }));

  test('a bot can join a voice call in a group direct message', () => withBot(async (client, gw) => {
    const members = [1001, gw.botId].map((id) => ({ user: client.session.users.get(id).info }));
    client._onSocketData(JSON.stringify({ t: 'dm_added', dm: { channel: { id: 77, name: 'Group' }, members } }));
    assert.equal((await within(client.voice.join('77'))).channelId, '77');
    client._onSocketData(JSON.stringify({ t: 'dm_added', dm: { channel: { id: 78 }, members: members.slice(0, 1) } }));
    await assert.rejects(within(client.voice.join('78')), /connect/);
  }));

  test('events nobody pulls are capped, and a program that pulls loses none', () => withBot(async (client) => {
    const flood = (from, count) => {
      for (let i = from; i < from + count; i += 1) client._onSocketData(JSON.stringify({ t: 'something_new', i }));
    };
    flood(0, 3000);
    assert.equal(client._queue.length, 1000);
    assert.equal((await within(client.nextEvent())).msg.i, 2000);
    flood(3000, 2000);
    for (let i = 2001; i < 5000; i += 1) assert.equal((await client.nextEvent()).msg.i, i);
  }));

  test('the protocol page matches what the client sends', () => {
    const page = readFileSync(new URL('../docs/sdk/protocol.md', import.meta.url), 'utf8');
    assert.doesNotMatch(page, /There's no request id/);
    assert.doesNotMatch(page, /There's no session resume/);
    assert.doesNotMatch(page, /^- voice$/m);
    assert.match(page, /"t":"resume"/);
    assert.match(page, /"t":"ack"/);
  });
});
