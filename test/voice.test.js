import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../index.js';
import { Identity } from '../src/crypto.js';
import { startMockGateway, userInfo } from './helpers/mock-gateway.js';

const ALICE = 1001;
const BOB = 1002;
const CHANNEL = 42;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await wait(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// A bot with alice and bob in its server. `call` plays the server's side of a call.
async function withCall(run, options = {}) {
  const gw = await startMockGateway();
  const client = new Client({
    keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json'),
    url: gw.url,
    reconnect: false,
    ...options,
  });
  const bob = Identity.generate();
  const people = { [ALICE]: gw.person, [BOB]: bob };
  const heard = [];
  for (const type of ['voiceKey', 'voiceKeyChange', 'voiceMemberJoin', 'voiceMemberLeave', 'error']) {
    client.on(type, (event) => heard.push({ type, event }));
  }
  const receive = (frame) => client._onSocketData(JSON.stringify(frame));
  const call = {
    people,
    receive,
    events: (type) => heard.filter((item) => item.type === type).map((item) => item.event),
    state: (ids, channelId = CHANNEL) => receive({
      t: 'voice_state',
      server_id: 9,
      state: { channel_id: channelId, participants: ids.map((id) => ({ user_id: id })) },
    }),
    signal: (from, data, { ts = Date.now(), as = from, context = `sig:${from}:${gw.botId}`, signer = people[from] } = {}) => receive({
      t: 'signal',
      from,
      envelope: signer.seal(as, context, Buffer.from(JSON.stringify({ ts, data })), [[gw.botId, client.identity.dhPk()]]),
    }),
    // What the bot sent to one person, opened with that person's keys.
    sentTo: (id) => gw.frames.filter((frame) => frame.t === 'signal' && frame.to === id).map((frame) => {
      assert.deepEqual(frame.envelope.keys.map((key) => key.recipient), [id]);
      const body = JSON.parse(people[id].open(id, `sig:${gw.botId}:${id}`, frame.envelope, client.identity.signPk()).toString('utf8'));
      assert.ok(Math.abs(Date.now() - body.ts) < 10000);
      return body.data;
    }),
  };
  try {
    await client.login(gw.token);
    receive({ t: 'member_joined', server_id: 9, member: { user: userInfo(BOB, bob, 'bob'), status: 'online', roles: [] } });
    await run(client, gw, call);
  } finally {
    client.destroy();
    await gw.close();
  }
}

const wire = (key) => ({ kind: 'key', id: key.id, key: Buffer.from(key.key).toString('base64') });
const aKey = (id = 7) => ({ kind: 'key', id, key: Buffer.alloc(32, id).toString('base64') });

describe('voice keys', { concurrency: true }, () => {
  test('join makes a key and sends it to the people already in the call', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE, BOB]);
    const joined = await client.voice.join('42');
    assert.ok(Number.isInteger(joined.key.id) && joined.key.id >= 0 && joined.key.id <= 255);
    assert.equal(joined.key.key.length, 32);
    for (const id of [ALICE, BOB]) {
      await until(() => call.sentTo(id).length, 'the key');
      assert.deepEqual(call.sentTo(id), [wire(joined.key)]);
    }
  }));

  test('someone joining gets a new key, and the bot is told to switch once it is out', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    const { key: first } = await client.voice.join('42');
    call.state([ALICE, gw.botId]);
    assert.deepEqual(call.events('voiceMemberJoin'), []);
    call.state([ALICE, BOB, gw.botId]);
    assert.deepEqual(call.events('voiceMemberJoin'), [{ channelId: '42', userId: '1002' }]);
    await until(() => call.sentTo(BOB).length && call.sentTo(ALICE).length === 2, 'the new key');
    const [fresh] = call.sentTo(BOB);
    assert.deepEqual(call.sentTo(ALICE), [wire(first), fresh]);
    assert.equal(fresh.id, (first.id + 1) % 255);
    assert.notEqual(fresh.key, wire(first).key);
    assert.deepEqual(call.events('voiceKeyChange'), []);
    const [change] = await until(() => call.events('voiceKeyChange').length && call.events('voiceKeyChange'), 'voiceKeyChange');
    assert.equal(change.channelId, '42');
    assert.deepEqual(wire(change), fresh);
    call.state([ALICE, BOB, gw.botId]);
    await wait(50);
    assert.equal(call.sentTo(BOB).length, 1);
  }));

  test('someone leaving does not get the new key', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE, BOB]);
    await client.voice.join('42');
    call.state([ALICE, gw.botId]);
    assert.deepEqual(call.events('voiceMemberLeave'), [{ channelId: '42', userId: '1002' }]);
    await until(() => call.sentTo(ALICE).length === 2, 'the new key');
    assert.equal(call.sentTo(BOB).length, 1);
  }));

  test('voice states for another channel, or without the bot, change nothing', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    await client.voice.join('42');
    call.state([BOB, gw.botId], 43);
    call.state([BOB]);
    call.receive({ t: 'voice_state', server_id: 9 });
    await until(() => call.sentTo(ALICE).length, 'the key');
    await wait(50);
    assert.equal(call.sentTo(BOB).length, 0);
    assert.equal(call.sentTo(ALICE).length, 1);
    assert.deepEqual(call.events('voiceMemberJoin'), []);
  }));

  test('a key request is answered only for people in the call', () => withCall(async (client, gw, call) => {
    call.signal(ALICE, { kind: 'key_request' });
    gw.setVoicePeers([ALICE]);
    await client.voice.join('42');
    call.signal(BOB, { kind: 'key_request' });
    call.signal(ALICE, { kind: 'key_request' });
    await until(() => call.sentTo(ALICE).length === 2, 'the answer');
    await wait(50);
    assert.equal(call.sentTo(BOB).length, 0);
    assert.deepEqual(call.sentTo(ALICE)[0], call.sentTo(ALICE)[1]);
  }));

  test('a received key is reported', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    await client.voice.join('42');
    call.signal(ALICE, aKey(200));
    const [event] = call.events('voiceKey');
    assert.equal(event.channelId, '42');
    assert.equal(event.userId, '1001');
    assert.deepEqual(wire(event), aKey(200));
  }));

  test('a key that arrives while the bot is joining is kept', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    const joining = client.voice.join('42');
    call.signal(ALICE, aKey());
    assert.equal(call.events('voiceKey').length, 0);
    await joining;
    assert.equal(call.events('voiceKey').length, 1);
  }));

  test('a key from a refused join is not reported in a later call', () => withCall(async (client, gw, call) => {
    gw.refuseNext('join_voice');
    const refused = assert.rejects(client.voice.join('42'), /refused/);
    call.signal(ALICE, aKey());
    await refused;
    await client.voice.join('42');
    assert.deepEqual(call.events('voiceKey'), []);
  }));

  test('forged, stale and malformed signals are ignored', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE, BOB]);
    await client.voice.join('42');
    call.signal(ALICE, aKey(), { ts: Date.now() - 121000 });
    call.signal(ALICE, aKey(), { ts: Date.now() + 121000 });
    call.signal(ALICE, aKey(), { ts: 'now' });
    call.signal(ALICE, aKey(), { as: BOB });
    call.signal(ALICE, aKey(), { signer: call.people[BOB] });
    call.signal(ALICE, aKey(), { context: `sig:${gw.botId}:${ALICE}` });
    call.signal(ALICE, aKey(), { context: 'msg:42' });
    call.signal(ALICE, { ...aKey(), id: 256 });
    call.signal(ALICE, { ...aKey(), id: '7' });
    call.signal(ALICE, { ...aKey(), key: Buffer.alloc(31).toString('base64') });
    call.signal(ALICE, { ...aKey(), key: 5 });
    call.signal(ALICE, null);
    call.signal(5555, aKey(), { signer: call.people[BOB] });
    call.receive({ t: 'signal', from: ALICE });
    call.receive({ t: 'signal' });
    assert.deepEqual(call.events('voiceKey'), []);
    call.signal(ALICE, aKey());
    assert.equal(call.events('voiceKey').length, 1);
  }));

  test('a person whose security key changed gets no key until the bot trusts them', () => withCall(async (client, gw, call) => {
    call.people[BOB] = Identity.generate();
    call.receive({ t: 'user_updated', user: userInfo(BOB, call.people[BOB], 'bob') });
    gw.setVoicePeers([ALICE, BOB]);
    const { key } = await client.voice.join('42');
    call.signal(BOB, aKey());
    call.signal(BOB, { kind: 'key_request' });
    await until(() => call.sentTo(ALICE).length, 'the key');
    assert.equal(call.sentTo(BOB).length, 0);
    assert.deepEqual(call.events('voiceKey'), []);
    assert.equal(call.events('error').length, 1);
    assert.match(call.events('error')[0].message, /bob/);
    await assert.rejects(client.voice.requestKey('1002'), /security key/);
    client.trustUserKey('1002');
    await until(() => call.sentTo(BOB).length, 'the key');
    assert.deepEqual(call.sentTo(BOB), [wire(key)]);
  }));

  test('requestKey asks one person in the call', () => withCall(async (client, gw, call) => {
    await assert.rejects(client.voice.requestKey('1001'), /not in a voice call/);
    gw.setVoicePeers([ALICE]);
    await client.voice.join('42');
    await client.voice.requestKey('1001');
    await until(() => call.sentTo(ALICE).length === 2, 'the request');
    assert.deepEqual(call.sentTo(ALICE)[1], { kind: 'key_request' });
    await assert.rejects(client.voice.requestKey('1002'), { kind: 'not_found' });
  }));

  test('nothing is sent or reported after the call ends', () => withCall(async (client, gw, call) => {
    const ends = [
      () => client.voice.leave(),
      () => call.receive({ t: 'voice_left', channel_id: CHANNEL }),
      () => client._drop('test'),
    ];
    for (const end of ends) {
      gw.setVoicePeers([ALICE]);
      await client.voice.join('42');
      call.state([ALICE, BOB, gw.botId]);
      await until(() => call.sentTo(BOB).length, 'the new key');
      await end();
      const before = gw.frames.length;
      const keys = call.events('voiceKey').length;
      call.signal(ALICE, { kind: 'key_request' });
      call.signal(ALICE, aKey());
      call.state([ALICE, gw.botId]);
      await wait(1100);
      assert.deepEqual(call.events('voiceKeyChange'), []);
      assert.equal(call.events('voiceKey').length, keys);
      assert.equal(gw.frames.length, before);
      gw.frames.length = 0;
    }
  }));

  test('a refused leave keeps the call going', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    await client.voice.join('42');
    gw.refuseNext('leave_voice');
    await assert.rejects(client.voice.leave(), /refused/);
    call.signal(ALICE, { kind: 'key_request' });
    await until(() => call.sentTo(ALICE).length === 2, 'the answer');
  }));

  test('key bytes stay out of the event stream, logs and JSON', () => withCall(async (client, gw, call) => {
    const stream = [];
    client.on('event', (event) => stream.push(event));
    gw.setVoicePeers([ALICE]);
    const joined = await client.voice.join('42');
    call.signal(ALICE, aKey());
    call.state([ALICE, BOB, gw.botId]);
    await until(() => call.events('voiceKeyChange').length, 'voiceKeyChange');
    const held = [joined.key, call.events('voiceKey')[0], call.events('voiceKeyChange')[0]];
    const text = [JSON.stringify([stream, joined, held]), inspect([stream, joined, held, client.voice], { depth: 9 })].join('\n');
    for (const { key } of held) {
      const bytes = Buffer.from(key);
      assert.ok(!text.includes(bytes.toString('base64')));
      assert.ok(!text.includes(bytes.toString('hex').slice(0, 16)));
      assert.ok(!text.includes([...bytes].slice(0, 6).join(',')));
      assert.ok(!text.includes([...bytes].slice(0, 6).join(', ')));
    }
    assert.ok(stream.some((event) => event.msg?.t === 'voice_state'));
  }));

  test('changing a key the bot was given does not change what the library sends', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([ALICE]);
    const { key } = await client.voice.join('42');
    key.key.fill(0);
    call.signal(ALICE, { kind: 'key_request' });
    await until(() => call.sentTo(ALICE).length === 2, 'the answer');
    assert.deepEqual(call.sentTo(ALICE)[0], call.sentTo(ALICE)[1]);
  }));
});

describe('finding the voice channel someone is in', { concurrency: true }, () => {
  const lab = (extra = {}) => ({
    id: 9,
    name: 'Lab',
    owner_id: ALICE,
    everyone: 37870727,
    roles: [],
    members: [],
    channels: [42, 43].map((id) => ({ id, server_id: 9, name: `voice ${id}`, kind: 'voice', position: 0, overrides: [] })),
    voice: [],
    ...extra,
  });
  const inVoice = (channelId, ...ids) => ({ channel_id: channelId, participants: ids.map((id) => ({ user_id: id })) });

  test('people already in voice at login are found', async () => {
    const gw = await startMockGateway();
    gw.setVoiceStates([inVoice(42, ALICE)]);
    const client = new Client({
      keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json'),
      url: gw.url,
      reconnect: { initialDelayMs: 10, maxDelayMs: 10 },
    });
    client.on('error', () => {});
    try {
      assert.throws(() => client.voice.channelOf('1001', '9'), { kind: 'not_connected' });
      await client.login(gw.token);
      assert.equal(client.voice.channelOf('1001', '9'), '42');
      assert.equal(client.voice.channelOf(ALICE, 9), '42');
      assert.equal(client.voice.channelOf('1002', '9'), null);

      // Alice leaves and Bob joins while the bot is away.
      gw.setVoiceStates([inVoice(42, BOB)]);
      const back = new Promise((resolve) => client.once('ready', resolve));
      client._drop('test');
      assert.throws(() => client.voice.channelOf('1001', '9'), { kind: 'not_connected' });
      await back;
      assert.equal(client.voice.channelOf('1001', '9'), null);
      assert.equal(client.voice.channelOf('1002', '9'), '42');
    } finally {
      client.destroy();
      await gw.close();
    }
  });

  test('joining, moving and leaving are followed without the bot being in a call', () => withCall(async (client, gw, call) => {
    call.receive({ t: 'server_sync', server: lab() });
    assert.equal(client.voice.channelOf('1001', '9'), null);
    call.state([ALICE, BOB]);
    assert.equal(client.voice.channelOf('1001', '9'), '42');
    // The new channel's list can come before the old one's.
    call.state([ALICE], 43);
    assert.equal(client.voice.channelOf('1001', '9'), '43');
    call.state([BOB]);
    assert.equal(client.voice.channelOf('1001', '9'), '43');
    assert.equal(client.voice.channelOf('1002', '9'), '42');
    call.state([], 43);
    assert.equal(client.voice.channelOf('1001', '9'), null);
  }));

  test('a server that is added or synced brings its own list', () => withCall(async (client, gw, call) => {
    call.receive({ t: 'server_added', server: lab({ id: 10, channels: [{ id: 50, server_id: 10, kind: 'voice' }], voice: [inVoice(50, BOB)] }) });
    assert.equal(client.voice.channelOf('1002', '10'), '50');
    call.state([ALICE]);
    call.receive({ t: 'server_sync', server: lab({ voice: [inVoice(43, BOB)] }) });
    assert.equal(client.voice.channelOf('1001', '9'), null);
    assert.equal(client.voice.channelOf('1002', '9'), '43');
  }));

  test('only the given server is searched', () => withCall(async (client, gw, call) => {
    call.receive({ t: 'server_added', server: lab({ id: 10, channels: [{ id: 50, server_id: 10, kind: 'voice' }], voice: [inVoice(50, ALICE)] }) });
    assert.equal(client.voice.channelOf('1001', '9'), null);
    assert.equal(client.voice.channelOf('1001', '10'), '50');
    assert.equal(client.voice.channelOf('1001', '11'), null);
    assert.throws(() => client.voice.channelOf('1001'), /Bad id/);
    // Calls in direct messages have no server.
    call.receive({ t: 'voice_state', state: inVoice(77, BOB) });
    call.receive({ t: 'voice_state', server_id: null, state: inVoice(42, BOB) });
    assert.equal(client.voice.channelOf('1002', '9'), null);
  }));

  test('deleted channels and removed servers are forgotten', () => withCall(async (client, gw, call) => {
    call.receive({ t: 'server_sync', server: lab() });
    call.state([ALICE]);
    call.state([BOB], 43);
    call.receive({ t: 'channel_deleted', server_id: 9, channel_id: 42 });
    assert.equal(client.voice.channelOf('1001', '9'), null);
    call.state([ALICE]);
    assert.equal(client.voice.channelOf('1001', '9'), null);
    assert.equal(client.voice.channelOf('1002', '9'), '43');
    call.receive({ t: 'server_removed', server_id: 9 });
    assert.equal(client.voice.channelOf('1002', '9'), null);
    call.state([BOB], 43);
    assert.equal(client.voice.channelOf('1002', '9'), null);
  }));
});

// On its own: making this many keys holds up tests that run beside it.
describe('voice key indexes', () => {
  test('the bot never uses key index 255, which LiveKit clients refuse', () => withCall(async (client, gw, call) => {
    gw.setVoicePeers([BOB]);
    await client.voice.join('42');
    for (let i = 0; i < 130; i += 1) {
      call.state([ALICE, BOB, gw.botId]);
      call.state([BOB, gw.botId]);
    }
    const sent = () => gw.frames.filter((frame) => frame.t === 'signal' && frame.to === BOB);
    await until(() => sent().length === 261, 'the keys', 15000);
    const used = new Set(call.sentTo(BOB).map((data) => data.id));
    assert.deepEqual([...used].sort((a, b) => a - b), Array.from({ length: 255 }, (_, i) => i));
  }));
});
