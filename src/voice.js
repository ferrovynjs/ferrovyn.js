import { randomBytes, randomInt } from 'node:crypto';
import { CONNECT } from './perms.js';
import { FerrovynError } from './errors.js';
import { idNum, idStr } from './ids.js';

// How long everyone gets to receive a new key before the bot encrypts with it.
const KEY_SWITCH_DELAY_MS = 1000;
// Key indexes go up to 255, but LiveKit's native clients refuse that last one.
const KEY_INDEXES = 255;
const EARLY_SIGNALS_MAX = 100;

// The key bytes are left out when this is logged, spread or turned into JSON.
function withKey(fields, raw) {
  return Object.defineProperty(fields, 'key', { value: new Uint8Array(raw) });
}

function parseKey(data) {
  if (!Number.isInteger(data.id) || data.id < 0 || data.id > 255 || typeof data.key !== 'string') return null;
  const raw = Buffer.from(data.key, 'base64');
  return raw.length === 32 ? { id: data.id, raw } : null;
}

export class Voice {
  #client;
  #call = null;
  #early = [];

  constructor(client) {
    this.#client = client;
  }

  async join(channelId) {
    const client = this.#client;
    client._requireConnected();
    client._requirePerm(channelId, CONNECT);
    if (!client._findPending((entry) => entry.kind === 'voice')) this.#early = [];
    return client._request({ t: 'join_voice', channel_id: idNum(channelId), livekit: true }, {
      kind: 'voice',
      channelId: idStr(channelId),
      timeout: 'The server did not join voice',
    });
  }

  async leave() {
    this.#client._requireConnected();
    const call = this.#call;
    // The server answers a leave with only an ack. voice_left means it removed the bot itself.
    await this.#client._request({ t: 'leave_voice' }, { kind: 'ack', timeout: 'The server did not leave voice' });
    if (this.#call === call) this._end();
  }

  // Channels the session no longer knows are skipped, so a late frame can't bring one back.
  channelOf(userId, serverId) {
    this.#client._requireConnected();
    const { servers, channelServer } = this.#client.session;
    const user = idNum(userId);
    const server = idNum(serverId);
    const found = (servers.get(server)?.voice ?? []).find((state) => channelServer.get(idNum(state.channel_id)) === server
      && state.participants.some((person) => idNum(person.user_id) === user));
    return found ? idStr(found.channel_id) : null;
  }

  async requestKey(userId) {
    this.#client._requireConnected();
    if (!this.#call) throw new FerrovynError({ kind: 'invalid_argument', message: 'The bot is not in a voice call' });
    if (!this.#call.members.has(idNum(userId))) {
      throw new FerrovynError({ kind: 'not_found', message: 'That person is not in the call' });
    }
    this.#signal(idNum(userId), { kind: 'key_request' });
  }

  _onJoined(msg) {
    const client = this.#client;
    const channelId = idStr(msg.channel_id);
    const joining = client._findPending((entry) => entry.kind === 'voice' && entry.channelId === channelId);
    if (joining) {
      const early = this.#early;
      this._end();
      const peers = (msg.peers ?? []).map(idNum);
      const me = idNum(client.session.me.id);
      const key = { id: randomInt(KEY_INDEXES), raw: randomBytes(32) };
      this.#call = { channelId, key, members: new Set(peers.filter((id) => id !== me)), refused: new Set(), timers: new Set() };
      client._settle(joining.rid, null, {
        channelId,
        peers: peers.map(idStr),
        livekit: msg.livekit ?? null,
        sfu: Boolean(msg.sfu),
        key: withKey({ id: key.id }, key.raw),
      });
      for (const id of this.#call.members) this._sendKey(id);
      for (const signal of early) this._onSignal(signal);
    } else if (this.#call?.channelId !== channelId) {
      this._end();
    }
    client.emit('voiceJoin', channelId);
  }

  _onLeft(msg) {
    const channelId = idStr(msg.channel_id);
    if (this.#call?.channelId === channelId) this._end();
    this.#client.emit('voiceLeave', channelId);
  }

  _onState({ server_id: serverId, state }) {
    if (!Array.isArray(state?.participants)) return;
    const channelId = idStr(state.channel_id);
    // Calls in direct messages have no server.
    const server = serverId == null ? null : this.#client.session.servers.get(idNum(serverId));
    if (server) {
      // Newest first: someone moving can be in both channels' lists for a moment.
      server.voice = [state, ...(server.voice ?? []).filter((other) => idStr(other.channel_id) !== channelId)];
    }
    const call = this.#call;
    if (channelId !== call?.channelId) return;
    const me = idNum(this.#client.session.me.id);
    const now = new Set(state.participants.map((person) => idNum(person.user_id)));
    // Without the bot in it, this list is from before it joined or after it left.
    if (!now.delete(me)) return;
    const joined = [...now].filter((id) => !call.members.has(id));
    const left = [...call.members].filter((id) => !now.has(id));
    if (!joined.length && !left.length) return;
    call.members = now;
    for (const id of left) call.refused.delete(id);
    this.#changeKey(call);
    for (const id of left) this.#client.emit('voiceMemberLeave', { channelId, userId: idStr(id) });
    for (const id of joined) this.#client.emit('voiceMemberJoin', { channelId, userId: idStr(id) });
  }

  _onSignal(msg) {
    const client = this.#client;
    const call = this.#call;
    // Others can answer a join before the bot hears that it joined.
    if (client._findPending((entry) => entry.kind === 'voice')) {
      if (this.#early.length < EARLY_SIGNALS_MAX) this.#early.push(msg);
      if (!call) return;
    }
    if (!call) return;
    let data;
    try {
      data = client.session.openSignal(msg);
    } catch {
      return;
    }
    const from = idNum(msg.from);
    if (data?.kind === 'key_request') {
      if (call.members.has(from)) this._sendKey(from);
    } else if (data?.kind === 'key') {
      const key = parseKey(data);
      if (key) client.emit('voiceKey', withKey({ channelId: call.channelId, userId: idStr(from), id: key.id }, key.raw));
    }
  }

  // Sends the bot's key to someone in the call. People it can't trust get none.
  _sendKey(userId) {
    const call = this.#call;
    if (!call?.members.has(userId)) return;
    try {
      this.#signal(userId, { kind: 'key', id: call.key.id, key: call.key.raw.toString('base64') });
      call.refused.delete(userId);
    } catch (err) {
      // A dropped connection ends the call, so only a refusal is worth telling, once.
      if (err.kind === 'not_connected' || call.refused.has(userId)) return;
      call.refused.add(userId);
      this.#client._emitError(err);
    }
  }

  _end() {
    for (const timer of this.#call?.timers ?? []) clearTimeout(timer);
    this.#call = null;
    this.#early = [];
  }

  // People who left can't follow the call any further, and people who joined
  // can't open what was said before.
  #changeKey(call) {
    const key = { id: (call.key.id + 1) % KEY_INDEXES, raw: randomBytes(32) };
    call.key = key;
    for (const id of call.members) this._sendKey(id);
    const timer = setTimeout(() => {
      call.timers.delete(timer);
      this.#client.emit('voiceKeyChange', withKey({ channelId: call.channelId, id: key.id }, key.raw));
    }, KEY_SWITCH_DELAY_MS);
    call.timers.add(timer);
  }

  #signal(userId, data) {
    this.#client._sendFrame({ t: 'signal', to: userId, envelope: this.#client.session.sealSignal(userId, data) });
  }
}
