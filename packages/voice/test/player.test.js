import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createJoinVoice } from '../src/player.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FRAME = 3840; // 20 ms of 48 kHz 16-bit stereo

async function until(check, what, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await wait(2);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const refusal = (kind) => Object.assign(new Error(`refused: ${kind}`), { kind });

// A client, media connections and a decoder that need no server, LiveKit or FFmpeg.
function setup() {
  const client = new EventEmitter();
  const calls = [];
  const media = [];
  const decoders = [];
  let joinError = null;
  let connectGate = null;
  client.voice = {
    async join(channelId) {
      calls.push(`join ${channelId}`);
      if (joinError) throw joinError;
      return { channelId, livekit: { url: 'ws://x', token: 't' }, key: { id: calls.length, key: new Uint8Array(32) } };
    },
    async leave() { calls.push('leave'); },
  };
  async function connect(call, key, onClose) {
    const item = { call, keys: [key.id], frames: [], open: true, flushed: 0, onClose };
    media.push(item);
    await connectGate;
    return {
      setKey: (next) => item.keys.push(next.id),
      async write(samples) {
        await wait(1);
        if (!item.open) throw new Error('closed');
        item.frames.push(samples);
      },
      flush: () => { item.flushed += 1; },
      async drained() {},
      async close() { item.open = false; },
    };
  }
  // Input is { frames, sample, fail, endless }.
  function decode(input) {
    const state = { input, killed: false };
    return {
      async* [Symbol.asyncIterator]() {
        decoders.push(state);
        for (let i = 0; !state.killed && (input.endless || i < input.frames); i += 1) {
          yield Buffer.from(new Int16Array(FRAME / 2).fill(input.sample ?? 1000).buffer);
          await null;
        }
        if (input.tail) yield Buffer.alloc(input.tail, 1);
        if (input.fail) throw new Error('bad song');
      },
      kill: () => {
        state.killed = true;
        input.killed = true;
      },
    };
  }
  const joinVoice = createJoinVoice({ connect, decode, retryMs: 10 });
  return {
    client, calls, media, decoders, joinVoice,
    refuse: (err) => { joinError = err; },
    gate: (promise) => { connectGate = promise; },
  };
}

function listen(player) {
  const heard = [];
  for (const type of ['start', 'end', 'idle', 'leave', 'error']) {
    player.on(type, (...args) => heard.push([type, ...args.map((arg) => (arg instanceof Error ? arg.message : arg?.name ?? arg))]));
  }
  return heard;
}

describe('player', { concurrency: true }, () => {
  test('plays songs in order and says how each ended', async () => {
    const { joinVoice, client, media } = setup();
    const player = await joinVoice(client, '42');
    const heard = listen(player);
    const first = player.play({ name: 'a', frames: 3, sample: 1 });
    const second = player.play({ name: 'b', frames: 2, sample: 2 });
    assert.deepEqual(player.queue.map((song) => song.name), ['b']);
    assert.equal(player.current.name, 'a');
    assert.deepEqual(await Promise.all([first, second]), ['finished', 'finished']);
    await until(() => heard.length === 5, 'idle');
    assert.deepEqual(heard, [['start', 'a'], ['end', 'a', 'finished'], ['start', 'b'], ['end', 'b', 'finished'], ['idle']]);
    assert.deepEqual(media[0].frames.map((frame) => frame[0]), [1, 1, 1, 2, 2]);
    assert.equal(player.current, null);
  });

  test('the last part of a song is filled up to a whole frame', async () => {
    const { joinVoice, client, media } = setup();
    const player = await joinVoice(client, '42');
    await player.play({ frames: 1, tail: 100 });
    assert.deepEqual(media[0].frames.map((frame) => frame.length), [FRAME / 2, FRAME / 2]);
    assert.notEqual(media[0].frames[1][0], 0);
    assert.equal(media[0].frames[1][50], 0);
  });

  test('a song that fails does not stop the next one', async () => {
    const { joinVoice, client } = setup();
    const player = await joinVoice(client, '42');
    assert.equal(await player.play({ frames: 1, fail: true }), 'failed'); // nobody listens for error
    const heard = listen(player);
    const results = await Promise.all([player.play({ name: 'a', frames: 1, fail: true }), player.play({ name: 'b', frames: 1 })]);
    assert.deepEqual(results, ['failed', 'finished']);
    assert.ok(heard.some((event) => event[0] === 'error' && event[1] === 'bad song' && event[2] === 'a'));
  });

  test('skip ends one song, stop ends them all', async () => {
    const { joinVoice, client, media, decoders } = setup();
    const player = await joinVoice(client, '42');
    const inputs = ['a', 'b', 'c'].map((name) => ({ name, endless: true }));
    const songs = inputs.map((input) => player.play(input));
    await until(() => media[0].frames.length > 2, 'audio');
    player.skip();
    assert.equal(await songs[0], 'skipped');
    assert.equal(decoders[0].killed, true);
    assert.equal(media[0].flushed, 1);
    await until(() => player.current?.name === 'b', 'the next song');
    player.stop();
    assert.deepEqual(await Promise.all(songs), ['skipped', 'skipped', 'skipped']);
    assert.equal(decoders.length, 2);
    assert.ok(inputs.every((input) => input.killed)); // also the one that never played
    player.skip(); // nothing is playing
    assert.equal(await player.play({ frames: 1 }), 'finished');
  });

  test('pause holds the song and resume goes on with it', async () => {
    const { joinVoice, client, media } = setup();
    const player = await joinVoice(client, '42');
    const song = player.play({ endless: true });
    await until(() => media[0].frames.length > 2, 'audio');
    player.pause();
    assert.equal(player.paused, true);
    await wait(20);
    const held = media[0].frames.length;
    await wait(60);
    assert.equal(media[0].frames.length, held);
    player.resume();
    await until(() => media[0].frames.length > held, 'more audio');
    player.pause();
    player.skip();
    assert.equal(await song, 'skipped');
  });

  test('volume scales the samples and never wraps around', async () => {
    const { joinVoice, client, media } = setup();
    const player = await joinVoice(client, '42');
    assert.equal(player.volume, 1);
    player.volume = 0.5;
    await player.play({ frames: 1, sample: 1000 });
    player.volume = 2;
    await player.play({ frames: 1, sample: 30000 });
    await player.play({ frames: 1, sample: -30000 });
    assert.deepEqual(media[0].frames.map((frame) => frame[0]), [500, 32767, -32768]);
    for (const bad of [-1, 2.1, NaN, '1', null]) assert.throws(() => { player.volume = bad; }, /volume/i);
  });

  test('new keys reach the media connection, also ones that arrive while connecting', async () => {
    const { joinVoice, client, media, gate } = setup();
    let open;
    gate(new Promise((resolve) => { open = resolve; }));
    const joining = joinVoice(client, '42');
    await until(() => media.length, 'the connection');
    client.emit('voiceKeyChange', { channelId: '42', id: 8 });
    open();
    await joining;
    client.emit('voiceKeyChange', { channelId: '43', id: 99 });
    client.emit('voiceKeyChange', { channelId: '42', id: 9 });
    assert.deepEqual(media[0].keys, [1, 8, 9]);
  });

  test('a song goes on after the connection is lost', async () => {
    const { joinVoice, client, media, calls } = setup();
    const player = await joinVoice(client, '42');
    const song = player.play({ endless: true });
    await until(() => media[0].frames.length > 2, 'audio');
    // LiveKit gives up on the room.
    media[0].open = false;
    media[0].onClose();
    await until(() => media[1]?.frames.length > 2, 'audio in the second room');
    // The bot loses the server and logs in again.
    client.emit('disconnected');
    client.emit('ready');
    await until(() => media[2]?.frames.length > 2, 'audio in the third room');
    assert.equal(media[1].open, false);
    assert.deepEqual(calls, ['join 42', 'join 42', 'join 42']);
    player.stop();
    assert.equal(await song, 'skipped');
  });

  test('a connection made for a call that has ended is not used', async () => {
    const { joinVoice, client, media, gate } = setup();
    const player = await joinVoice(client, '42');
    let open;
    gate(new Promise((resolve) => { open = resolve; }));
    media[0].onClose();
    await until(() => media.length === 2, 'the second connection');
    client.emit('disconnected');
    client.emit('ready');
    open();
    await until(() => media.length === 3, 'the third connection');
    await until(() => !media[1].open, 'the second connection to close');
    await player.play({ frames: 1 });
    assert.equal(media[2].frames.length, 1);
  });

  test('keeps trying to come back, unless it may not join any more', async () => {
    const { joinVoice, client, media, calls, refuse } = setup();
    const player = await joinVoice(client, '42');
    const heard = listen(player);
    const song = player.play({ endless: true });
    refuse(refusal('timeout'));
    media[0].onClose();
    await until(() => calls.length > 3, 'more tries');
    refuse(refusal('forbidden'));
    assert.equal(await song, 'skipped');
    await until(() => heard.at(-1)[0] === 'leave', 'leave');
    assert.deepEqual(heard.at(-1), ['leave', 'refused']);
    const tries = calls.length;
    await wait(50);
    assert.equal(calls.length, tries);
  });

  test('joinVoice rejects when the first join fails, and can be tried again', async () => {
    const { joinVoice, client, refuse, calls } = setup();
    refuse(refusal('forbidden'));
    await assert.rejects(joinVoice(client, '42'), { kind: 'forbidden' });
    assert.equal(client.eventNames().length, 0);
    refuse(null);
    await joinVoice(client, '42');
    assert.deepEqual(calls, ['join 42', 'join 42']);
  });

  test('a call that is not on LiveKit is left again', async () => {
    const { joinVoice, client, calls } = setup();
    const { join } = client.voice;
    client.voice.join = async (id) => ({ ...await join(id), livekit: null });
    await assert.rejects(joinVoice(client, '42'), /LiveKit/);
    assert.deepEqual(calls, ['join 42', 'leave']);
  });

  test('leaving ends everything', async () => {
    const { joinVoice, client, media, calls } = setup();
    const player = await joinVoice(client, '42');
    const heard = listen(player);
    const song = player.play({ endless: true });
    await player.leave();
    await player.leave();
    assert.equal(await song, 'skipped');
    assert.equal(media[0].open, false);
    assert.deepEqual(calls, ['join 42', 'leave']);
    assert.deepEqual(heard.filter((event) => event[0] === 'leave'), [['leave', 'left']]);
    assert.equal(client.eventNames().length, 0);
    assert.throws(() => player.play({ frames: 1 }), /left/);
  });

  test('being removed from the call, or the client stopping, ends the player', async () => {
    for (const [end, reason] of [[(c) => c.emit('voiceLeave', '42'), 'removed'], [(c) => c.emit('stopped'), 'stopped']]) {
      const { joinVoice, client, media, calls } = setup();
      const player = await joinVoice(client, '42');
      const heard = listen(player);
      client.emit('voiceLeave', '43');
      assert.equal(heard.length, 0);
      end(client);
      await until(() => heard.length, 'leave');
      assert.deepEqual(heard, [['leave', reason]]);
      assert.equal(media[0].open, false);
      assert.deepEqual(calls, ['join 42']);
    }
  });

  test('joining the same channel gives the same player, another channel moves the bot', async () => {
    const { joinVoice, client, calls } = setup();
    const [one, two] = await Promise.all([joinVoice(client, '42'), joinVoice(client, 42)]);
    assert.equal(one, two);
    assert.equal(one.channelId, '42');
    const heard = listen(one);
    const moved = await joinVoice(client, '43');
    assert.notEqual(moved, one);
    assert.deepEqual(heard, [['leave', 'left']]);
    assert.deepEqual(calls, ['join 42', 'leave', 'join 43']);
    await moved.leave();
    assert.notEqual(await joinVoice(client, '43'), moved);
  });
});
