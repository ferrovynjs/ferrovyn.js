import { EventEmitter } from 'node:events';

export const RATE = 48000;
export const CHANNELS = 2;
const FRAME_BYTES = (RATE / 50) * CHANNELS * 2; // 20 ms of 16-bit audio
const VOLUME_MAX = 2;
// Trying again won't help when the bot may not join, or the channel is gone.
const FINAL = new Set(['forbidden', 'not_found', 'unsupported']);

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Plays audio in one voice channel until it leaves. `joinVoice` makes these. */
export class Player extends EventEmitter {
  #client;
  #connect;
  #decode;
  #retryMs;
  #media = null; // the LiveKit connection, while there is one
  #key = null; // the key to encrypt with now
  #inCall = false;
  #epoch = 0; // goes up when the bot loses its server, which ends its call
  #joining = null;
  #wake = null;
  #ending = null;
  #queue = [];
  #song = null;
  #running = null; // settles when nothing is left to play
  #paused = false;
  #volume = 1;
  #listeners;

  constructor(client, channelId, { connect, decode, retryMs }) {
    super();
    this.channelId = channelId;
    this.#client = client;
    this.#connect = connect;
    this.#decode = decode;
    this.#retryMs = retryMs;
    this.#listeners = {
      voiceKeyChange: (change) => {
        if (change.channelId !== this.channelId) return;
        this.#key = change;
        this.#media?.setKey(change);
      },
      voiceLeave: (id) => { if (id === this.channelId) this.#end('removed'); },
      disconnected: () => {
        this.#epoch += 1;
        const media = this.#media;
        this.#media = null;
        media?.close().catch(() => {});
      },
      ready: () => { this.#stay(); },
      stopped: () => { this.#end('stopped'); },
    };
  }

  /** True once the player has left. It can't be used again. */
  get left() { return this.#ending !== null; }

  /** What is playing now, or null. */
  get current() { return this.#song?.input ?? null; }

  /** What plays after that. */
  get queue() { return this.#queue.map((song) => song.input); }

  get paused() { return this.#paused; }

  get volume() { return this.#volume; }

  set volume(value) {
    if (typeof value !== 'number' || !(value >= 0 && value <= VOLUME_MAX)) {
      throw new RangeError(`The volume must be a number from 0 to ${VOLUME_MAX}`);
    }
    this.#volume = value;
  }

  // Adds a song. Resolves, never rejects, once it is over: 'finished', 'skipped' or 'failed'.
  play(input) {
    if (this.left) throw new Error('The player has left the call');
    const song = { input, audio: this.#decode(input), skipped: false };
    const over = new Promise((resolve) => { song.resolve = resolve; });
    this.#queue.push(song);
    this.#running ??= this.#run();
    return over;
  }

  skip() {
    if (!this.#song) return;
    this.#song.skipped = true;
    this.#song.audio.kill();
    this.#media?.flush();
  }

  stop() {
    for (const song of this.#queue.splice(0)) {
      song.audio.kill();
      song.resolve('skipped');
    }
    this.skip();
  }

  pause() { this.#paused = true; }

  resume() { this.#paused = false; }

  leave() { return this.#end('left'); }

  async _start() {
    for (const [type, listener] of Object.entries(this.#listeners)) this.#client.on(type, listener);
    try {
      await this.#attempt();
    } catch (err) {
      this.#ending = Promise.resolve();
      await this.#close();
      throw err;
    }
    if (!this.#media) await this.#stay();
  }

  async #attempt() {
    const epoch = this.#epoch;
    const call = await this.#client.voice.join(this.channelId);
    this.#inCall = true;
    if (!call.livekit) throw Object.assign(new Error('This call does not run on LiveKit'), { kind: 'unsupported' });
    const { key } = call;
    this.#key = key;
    let media = null;
    let closed = false;
    const connection = await this.#connect(call, key, () => {
      closed = true;
      if (!media || this.#media !== media) return;
      this.#media = null;
      this.#stay();
    });
    if (closed || this.left || epoch !== this.#epoch) {
      await connection.close().catch(() => {});
      return;
    }
    media = connection;
    this.#media = media;
    if (this.#key !== key) media.setKey(this.#key);
  }

  // Joins again after a lost connection, until it works or the player leaves.
  #stay() {
    this.#wake?.();
    this.#joining ??= (async () => {
      while (!this.left && !this.#media) {
        try {
          await this.#attempt();
        } catch (err) {
          if (this.left) return;
          if (err.kind !== 'not_connected') this.#report(err);
          if (FINAL.has(err.kind)) {
            this.#end('refused');
            return;
          }
        }
        if (!this.#media && !this.left) {
          await Promise.race([sleep(this.#retryMs), new Promise((resolve) => { this.#wake = resolve; })]);
        }
      }
    })().finally(() => { this.#joining = null; });
    return this.#joining;
  }

  #end(reason) {
    this.#ending ??= (async () => {
      this.stop();
      this.#wake?.();
      // A join that is still under way would put the bot back in the call.
      if (reason === 'left') await this.#joining;
      if (reason === 'removed' || reason === 'stopped') this.#inCall = false;
      await this.#close();
      await this.#running;
      this.emit('leave', reason);
    })();
    return this.#ending;
  }

  async #close() {
    for (const [type, listener] of Object.entries(this.#listeners)) this.#client.off(type, listener);
    const media = this.#media;
    this.#media = null;
    await media?.close().catch(() => {});
    if (this.#inCall) await this.#client.voice.leave().catch(() => {});
    this.#inCall = false;
  }

  // EventEmitter throws when 'error' has no listener, which would end the bot's process.
  #report(err, input) {
    if (this.listenerCount('error') > 0) this.emit('error', err, input);
  }

  async #run() {
    try {
      while (this.#queue.length) {
        const song = this.#queue.shift();
        this.#song = song;
        this.emit('start', song.input);
        const result = await this.#playSong(song);
        this.#song = null;
        song.resolve(result);
        this.emit('end', song.input, result);
      }
    } finally {
      this.#song = null;
      this.#running = null;
    }
    if (!this.left) this.emit('idle');
  }

  async #playSong(song) {
    try {
      let rest = Buffer.alloc(0);
      for await (const chunk of song.audio) {
        rest = Buffer.concat([rest, chunk]);
        let at = 0;
        for (; rest.length - at >= FRAME_BYTES && !song.skipped; at += FRAME_BYTES) {
          await this.#send(song, rest.subarray(at, at + FRAME_BYTES));
        }
        if (song.skipped) return 'skipped';
        rest = rest.subarray(at);
      }
      if (rest.length) await this.#send(song, Buffer.concat([rest], FRAME_BYTES));
      if (!song.skipped) await this.#media?.drained();
      return song.skipped ? 'skipped' : 'finished';
    } catch (err) {
      if (song.skipped) return 'skipped';
      this.#report(err, song.input);
      return 'failed';
    } finally {
      song.audio.kill();
    }
  }

  async #send(song, bytes) {
    const samples = new Int16Array(FRAME_BYTES / 2);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.max(-32768, Math.min(32767, Math.round(bytes.readInt16LE(i * 2) * this.#volume)));
    }
    while (!song.skipped) {
      // The song waits here while it is paused or the bot is reconnecting.
      if (this.#paused || !this.#media) {
        await sleep(20);
        continue;
      }
      try {
        await this.#media.write(samples);
        return;
      } catch {
        await sleep(20);
      }
    }
  }
}

export function createJoinVoice(parts) {
  const latest = new WeakMap(); // a bot can be in one call at a time

  return function joinVoice(client, channelId) {
    const id = String(channelId);
    const before = latest.get(client);
    if (before?.channelId === id && !before.player?.left) return before.promise;
    const entry = { channelId: id, player: null };
    entry.promise = (async () => {
      const old = await before?.promise.catch(() => null);
      await old?.leave();
      const player = new Player(client, id, parts);
      await player._start();
      entry.player = player;
      return player;
    })();
    latest.set(client, entry);
    entry.promise.catch(() => { if (latest.get(client) === entry) latest.delete(client); });
    return entry.promise;
  };
}
