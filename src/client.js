import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { httpBase, parseConfig } from './config.js';
import { loadOrCreateIdentity } from './keys.js';
import { Session, scrub } from './session.js';
import { TokenBucket } from './ratelimit.js';
import { reconnectDelay } from './backoff.js';
import { Redactor } from './redact.js';
import { FerrovynError, errorFromLogin, errorFromServer, isPermanent } from './errors.js';
import { ADD_REACTIONS, ATTACH_FILES, CONNECT, MANAGE_MESSAGES, SEND_MESSAGES, missing, permissionNames } from './perms.js';
import { downloadBytes, guessMime, uploadBytes } from './files.js';
import { idNum, idStr, stringifyIds } from './ids.js';
import { Channel, Message } from './message.js';
import { CommandInteraction } from './interaction.js';
import { activityPayload } from './activity.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wsUrl(url) {
  return `${url}${url.includes('?') ? '&' : '?'}categories=1&activity_kinds=1`;
}

function commandNameOk(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 32 && /^[a-z0-9_-]+$/.test(name);
}

function normalizeOutgoing(input) {
  if (typeof input === 'string') return { text: input, embeds: [], mentionUsers: [], replyTo: null, files: [] };
  if (!input || typeof input !== 'object') return { text: String(input ?? ''), embeds: [], mentionUsers: [], replyTo: null, files: [] };
  const embeds = input.embeds ?? (input.embed ? [input.embed] : []);
  return {
    text: input.text ?? '',
    embeds,
    mentionUsers: (input.mentionUsers ?? input.mention_users ?? []).map(idNum),
    replyTo: input.replyTo ?? input.reply_to ?? null,
    files: input.files ?? input.attachments ?? [],
  };
}

function publicAuthor(user) {
  if (!user) return { id: '', handle: '', username: '', displayName: '', bot: false };
  const tag = user.tag ? `#${String(user.tag).padStart(4, '0')}` : '';
  return {
    id: idStr(user.id),
    handle: `${user.username}${tag}`,
    username: user.username,
    displayName: user.display_name ?? user.displayName ?? user.username,
    bot: Boolean(user.bot),
  };
}

export class Client extends EventEmitter {
  constructor(options = {}) {
    super();
    if (Object.prototype.hasOwnProperty.call(options, 'intents')) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Ferrovyn bots do not use intents' });
    }
    if (Object.prototype.hasOwnProperty.call(options, 'presence')) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Ferrovyn bots do not use presence' });
    }
    this.options = { ...options };
    this.me = null;
    this.user = null;
    this.servers = new Map();
    this._messages = [];
    this._echoWaiters = [];
    this._pending = new Map();
    this._ridSeq = 0;
    this._lastCreated = 0;
    this._voiceWaiters = [];
    this._voiceLeave = null;
    this._editWaiters = new Map();
    this.voice = {
      join: (channelId) => this._joinVoice(channelId),
      leave: () => this._leaveVoice(),
    };
    this._queue = [];
    this._waiters = [];
    this._closed = false;
    this.commands = [];
    this.application = {
      commands: {
        set: (commands) => this._setCommands(commands),
      },
    };
  }

  async login(token) {
    const resolved = token ?? process.env.FERROVYN_BOT_TOKEN ?? process.env.FERROVYN_TOKEN;
    await this._start({ ...this.options, token: resolved });
    return this.user;
  }

  destroy() {
    this.close();
  }

  async _start(options) {
    this.config = parseConfig(options);
    this.redactor = new Redactor(this.config.token);
    this.identity = loadOrCreateIdentity(this.config.keysPath);
    this.session = new Session({ url: this.config.url, pinsPath: this.config.pinsPath, identity: this.identity });
    this.limiter = new TokenBucket(5, 1);
    this.state = 'reconnecting';
    this.historyWaiters = [];
    this._wantClose = false;
    this._resumed = false;
    await this._login(false);
    this._supervise();
  }

  _emitEvent(event) {
    const payload = stringifyIds(event);
    if (payload.type === 'ready') this.emit('ready', this);
    this.emit('event', payload);
    this._queueEvent(payload);
  }

  _queueEvent(payload) {
    if (this._waiters.length) this._waiters.shift()(payload);
    else this._queue.push(payload);
  }

  nextEvent() {
    if (this._queue.length) return Promise.resolve(this._queue.shift());
    if (this._closed) return Promise.resolve(null);
    return new Promise((resolve) => this._waiters.push(resolve));
  }

  _sendFrame(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new FerrovynError({ kind: 'not_connected', message: 'Not connected' });
    }
    this.ws.send(JSON.stringify(obj));
  }

  _tag(frame) {
    this._ridSeq += 1;
    return { ...frame, rid: `r${this._ridSeq}` };
  }

  _watch(rid) {
    const pending = new Promise((resolve, reject) => {
      this._pending.set(rid, { resolve, reject });
    });
    pending.catch(() => {});
    return pending;
  }

  _dispatch(frame) {
    const tagged = this._tag(frame);
    const pending = this._watch(tagged.rid);
    try {
      this._sendFrame(tagged);
    } catch (err) {
      this._settle(tagged.rid, err);
      throw err;
    }
    return pending;
  }

  _settle(rid, err, msg) {
    if (!rid || !this._pending.has(rid)) return false;
    const waiter = this._pending.get(rid);
    this._pending.delete(rid);
    if (err) waiter.reject(err);
    else waiter.resolve(msg);
    return true;
  }

  async _login(resumed) {
    const ws = new WebSocket(wsUrl(this.config.url), { maxPayload: 16 * 1024 * 1024 });
    this.ws = ws;
    const inbox = this._handshakeInbox(ws);
    const opened = new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', (err) => reject(errorFromLogin(`Couldn't reach the server: ${err.message}`, this.redactor)));
    });
    try {
      await opened;

      const challenge = await inbox.next(20000);
      if (challenge.t !== 'challenge') {
        throw new FerrovynError({ kind: 'protocol', message: 'Unexpected handshake from server' });
      }
      if (challenge.protocol !== 3) {
        throw new FerrovynError({
          kind: 'protocol',
          message: `Server speaks protocol v${challenge.protocol}, this client needs v3. Update Ferrovyn.`,
        });
      }
      const botId = this.config.token.split('.')[0];
      ws.send(JSON.stringify({
        t: 'bot_auth',
        token: this.config.token,
        sign_pk: this.identity.signPkB64(),
        dh_pk: this.identity.dhPkB64(),
        key_sig: this.identity.keySig(),
        sig: this.identity.signAuth(challenge.nonce, `bot#${botId}`),
      }));
      const reply = await inbox.next(60000);
      if (reply.t === 'suspended') {
        throw new FerrovynError({ kind: 'auth', code: 30001, message: 'This bot account is suspended' });
      }
      if (reply.t === 'error') throw this.redactor.error(errorFromLogin(reply.message, this.redactor));
      if (reply.t !== 'auth_ok') throw new FerrovynError({ kind: 'protocol', message: 'Unexpected reply from server' });
      if (reply.mls_enabled) {
        throw new FerrovynError({
          kind: 'crypto',
          message: 'This server requires MLS encryption, which ferrovyn.js 0.0.1 does not support',
        });
      }
      this.session.applyAuthOk(reply);
      this._syncServers();
      this.me = stringifyIds({
        id: reply.me.id,
        username: reply.me.username,
        displayName: reply.me.display_name,
        bot: true,
      });
      this.user = this.me;
      this.user.setStatus = (status) => this._setStatus(status);
      this.user.setActivity = (name, options) => this._setActivity(name, options);
      this.state = 'connected';
      this.lastHeard = Date.now();
      const leftover = inbox.take();
      inbox.stop();
      this._bindSocket(ws);
      this._emitEvent({
        type: 'ready',
        me: this.me,
        serverIds: (reply.servers ?? []).map((s) => idStr(s.id)),
        resumed,
      });
      if (this.commands.length) {
        this._sendFrame({ t: 'set_commands', commands: this.commands });
      }
      if (resumed && this._lastCreated > 0) {
        this._sendFrame({ t: 'resume', since: this._lastCreated });
      }
      for (const data of leftover) this._onSocketData(data);
    } catch (err) {
      inbox.stop();
      try { ws.close(); } catch { /* ignore */ }
      throw err;
    }
  }

  _handshakeInbox(ws) {
    const inbox = [];
    const waiters = [];
    let closed = false;
    const fail = (err) => {
      while (waiters.length) waiters.shift().reject(err);
    };
    const onMessage = (data) => {
      if (waiters.length) waiters.shift().resolve(data);
      else inbox.push(data);
    };
    const onClose = () => {
      closed = true;
      fail(errorFromLogin('Connection closed', this.redactor));
    };
    ws.on('message', onMessage);
    ws.on('close', onClose);
    const parse = (data) => {
      try {
        return JSON.parse(String(data));
      } catch {
        throw new FerrovynError({ kind: 'protocol', message: 'Bad server message' });
      }
    };
    return {
      next(timeoutMs) {
        if (inbox.length) return Promise.resolve(parse(inbox.shift()));
        if (closed) return Promise.reject(errorFromLogin('Connection closed', this.redactor));
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const index = waiters.findIndex((w) => w === entry);
            if (index !== -1) waiters.splice(index, 1);
            reject(new FerrovynError({ kind: 'network', message: 'Server did not respond' }));
          }, timeoutMs);
          const entry = {
            resolve: (data) => {
              clearTimeout(timer);
              try { resolve(parse(data)); } catch (err) { reject(err); }
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          };
          waiters.push(entry);
        });
      },
      take() {
        return inbox.splice(0);
      },
      stop() {
        ws.off('message', onMessage);
        ws.off('close', onClose);
      },
    };
  }

  _onSocketData(data) {
    this.lastHeard = Date.now();
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    this._handle(msg);
  }

  _bindSocket(ws) {
    ws.on('message', (data) => this._onSocketData(data));
    ws.on('close', () => {
      if (this.ws === ws && !this._wantClose) this._drop('Server closed the connection');
    });
    ws.on('error', () => {});
  }

  _handle(msg) {
    switch (msg.t) {
      case 'pong':
        return;
      case 'ack':
        this._settle(msg.rid, null, msg);
        return;
      case 'error': {
        const err = this.redactor.error(errorFromServer(msg.message, msg.code ?? 0, msg.retry_after_ms));
        this._settle(msg.rid, err);
        this.emit('error', err);
        this._emitEvent({ type: 'error', error: err.toJSON() });
        return;
      }
      case 'resumed':
        this._emitEvent({ type: 'resumed', truncated: Boolean(msg.truncated) });
        return;
      case 'voice_joined': {
        const waiter = this._voiceWaiters.shift();
        waiter?.resolve({
          channelId: idStr(msg.channel_id),
          peers: (msg.peers ?? []).map(idStr),
          livekit: msg.livekit ?? null,
          sfu: Boolean(msg.sfu),
        });
        this.emit('voiceJoin', idStr(msg.channel_id));
        return;
      }
      case 'voice_left': {
        const waiter = this._voiceLeave;
        this._voiceLeave = null;
        waiter?.resolve();
        this.emit('voiceLeave', idStr(msg.channel_id));
        return;
      }
      case 'suspended':
        this._stop(new FerrovynError({ kind: 'auth', message: 'This bot account was suspended' }));
        return;
      case 'server_added':
        this.session.ingestServer(msg.server);
        this._syncServers();
        const server = this.servers.get(idStr(msg.server.id));
        this.emit('serverCreate', server);
        this._queueEvent(server);
        return;
      case 'server_sync':
        this.session.ingestServer(msg.server);
        this._syncServers();
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      case 'server_removed':
        this.session.dropServer(msg.server_id);
        this._syncServers();
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      case 'dm_added':
        this.session.ingestDm(msg.dm);
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      case 'channel_deleted':
        this.session.dropChannel(msg.channel_id);
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      case 'member_joined': {
        const server = this.session.servers.get(idNum(msg.server_id));
        if (server) {
          server.members = [...(server.members ?? []).filter((m) => idNum(m.user.id) !== idNum(msg.member.user.id)), msg.member];
          const alert = this.session.learnUser(msg.member.user);
          if (alert) this._emitEvent({ type: 'securityAlert', ...alert });
        }
        this.emit('serverMemberAdd', { serverId: idStr(msg.server_id), user: publicAuthor(msg.member.user) });
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      }
      case 'member_left': {
        const server = this.session.servers.get(idNum(msg.server_id));
        if (server) server.members = (server.members ?? []).filter((m) => idNum(m.user.id) !== idNum(msg.user_id));
        this.emit('serverMemberRemove', { serverId: idStr(msg.server_id), userId: idStr(msg.user_id) });
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      }
      case 'channel_created':
      case 'channel_updated': {
        const channel = msg.channel;
        if (channel?.server_id) {
          this.session.channels.set(idNum(channel.id), channel);
          this.session.channelServer.set(idNum(channel.id), idNum(channel.server_id));
          this.session.channelOverrides.set(idNum(channel.id), channel.overrides ?? []);
          const server = this.session.servers.get(idNum(channel.server_id));
          if (server) {
            server.channels = [...(server.channels ?? []).filter((c) => idNum(c.id) !== idNum(channel.id)), channel];
          }
        }
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      }
      case 'user_updated': {
        const alert = this.session.learnUser(msg.user);
        if (alert) this._emitEvent({ type: 'securityAlert', ...alert });
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      }
      case 'message':
        this._onStored(msg.message, false);
        return;
      case 'message_updated':
        this._onUpdated(msg.message);
        return;
      case 'message_deleted':
        this._onDeleted(msg);
        return;
      case 'reaction_update':
        this._onReaction(msg);
        return;
      case 'typing': {
        const channel = new Channel(this, msg.channel_id, this.session.channelServer.get(idNum(msg.channel_id)) ?? null);
        const user = publicAuthor(this.session.users.get(idNum(msg.user_id))?.info ?? { id: msg.user_id, username: '', display_name: '' });
        this.emit('typingStart', channel, user);
        return;
      }
      case 'history':
        this._onHistory(msg);
        return;
      case 'auth_ok':
        return;
      default:
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
    }
  }

  _syncServers() {
    this.servers = new Map();
    for (const server of this.session.servers.values()) {
      const id = idStr(server.id);
      this.servers.set(id, {
        id,
        name: server.name,
        channels: (server.channels ?? []).map((channel) => new Channel(this, channel.id, id)),
      });
    }
  }

  _remember(message) {
    this._messages = this._messages.filter((item) => item.id !== message.id);
    this._messages.push(message);
    if (this._messages.length > 1000) this._messages.splice(0, this._messages.length - 1000);
  }

  _publicMessage(stored, body, skipped = []) {
    const user = this.session.users.get(idNum(stored.sender_id))?.info;
    const sid = this.session.channelServer.get(idNum(stored.channel_id));
    return new Message(this, {
      id: idStr(stored.id),
      channelId: idStr(stored.channel_id),
      serverId: sid == null ? null : idStr(sid),
      author: publicAuthor(user ?? { id: stored.sender_id, username: '', display_name: '' }),
      text: body.text ?? '',
      embeds: body.embeds ?? [],
      attachments: (body.files ?? []).map((f, index) => ({
        index,
        name: f.name,
        mime: f.mime,
        size: f.size,
        download: () => this._downloadFile(f),
      })),
      replyTo: body.reply ? stringifyIds(body.reply) : null,
      createdTimestamp: stored.created,
      editedTimestamp: stored.edited ?? null,
      skipped,
      reactions: stored.reactions ?? [],
    });
  }

  _onStored(stored, fromHistory) {
    const me = idNum(this.session.me.id);
    const own = idNum(stored.sender_id) === me;
    let body;
    try {
      body = this.session.openMessage(stored);
    } catch (err) {
      if (String(err.message).includes('MLS')) {
        this.emit('error', new FerrovynError({ kind: 'crypto', message: err.message }));
        this._emitEvent({ type: 'error', error: { kind: 'crypto', code: 0, message: err.message } });
      }
      return null;
    }
    if (stored.created > this._lastCreated) this._lastCreated = stored.created;
    const known = this._messages.some((item) => item.id === idStr(stored.id));
    const message = this._publicMessage(stored, body);
    this._remember(message);
    if (own && !fromHistory && this._echoWaiters.length) {
      const waiter = this._echoWaiters.shift();
      message.skipped = waiter.skipped;
      waiter.resolve(message);
    }
    if (own && !this.config.receiveOwnMessages && !fromHistory) return message;
    if (body.command && idNum(body.command.bot) === me && !message.author.bot) {
      if (!fromHistory) {
        const interaction = new CommandInteraction(this, {
          commandName: body.command.name,
          args: stringifyIds(body.command.args ?? {}),
          user: message.author,
          channel: message.channel,
          server: message.server,
          messageId: message.id,
        });
        this.emit('interactionCreate', interaction);
        this._queueEvent(interaction);
      }
      return message;
    }
    if (body.command) return message;
    if (!fromHistory && !known) {
      this.emit('messageCreate', message);
      this._queueEvent(message);
    }
    return message;
  }

  _onHistory(msg) {
    for (const user of msg.users ?? []) {
      const alert = this.session.learnUser(user);
      if (alert) this._emitEvent({ type: 'securityAlert', ...alert });
    }
    const messages = [];
    for (const stored of msg.messages ?? []) {
      const opened = this._onStored(stored, true);
      if (opened) messages.push(opened);
    }
    const waiter = this.historyWaiters.find((w) => w.channelId === idStr(msg.channel_id));
    if (waiter) {
      this.historyWaiters = this.historyWaiters.filter((w) => w !== waiter);
      waiter.resolve({ channelId: idStr(msg.channel_id), messages, hasMore: Boolean(msg.has_more) });
    } else {
      this._emitEvent({ type: 'raw', msg: scrub({ ...msg, messages: undefined }) });
    }
  }

  async _supervise() {
    const tick = setInterval(() => {
      if (this._wantClose || this.state !== 'connected') return;
      if (Date.now() - this.lastHeard > this.config.heartbeat.timeoutMs) {
        this._drop('No heartbeat from the server');
        return;
      }
      try {
        this._sendFrame({ t: 'ping' });
      } catch {
        this._drop('Connection lost');
      }
    }, this.config.heartbeat.intervalMs);
    this._tick = tick;
  }

  async _drop(reason) {
    if (this._wantClose || this.state === 'reconnecting' || this._closed) return;
    this.state = 'reconnecting';
    try { this.ws?.close(); } catch { /* ignore */ }
    this._emitEvent({ type: 'disconnected', reason: this.redactor.text(reason), reconnecting: this.config.reconnect.enabled });
    if (!this.config.reconnect.enabled) {
      this._stop(new FerrovynError({ kind: 'network', message: `Disconnected: ${reason}` }));
      return;
    }
    let attempt = 0;
    while (!this._wantClose) {
      attempt += 1;
      if (this.config.reconnect.maxAttempts > 0 && attempt > this.config.reconnect.maxAttempts) {
        this._stop(new FerrovynError({ kind: 'network', message: `Gave up reconnecting after ${attempt - 1} attempts` }));
        return;
      }
      const delay = reconnectDelay(attempt, Math.random(), this.config.reconnect.initialDelayMs, this.config.reconnect.maxDelayMs);
      await sleep(delay);
      try {
        await this._login(true);
        return;
      } catch (err) {
        if (isPermanent(err)) {
          this._stop(err);
          return;
        }
      }
    }
  }

  _stop(error) {
    if (this._closed) return;
    this._closed = true;
    this.state = 'stopped';
    clearInterval(this._tick);
    try { this.ws?.close(); } catch { /* ignore */ }
    this._emitEvent({ type: 'stopped', error: this.redactor.error(error).toJSON() });
    while (this._waiters.length) this._waiters.shift()(null);
    const closed = this.redactor.error(error);
    while (this.historyWaiters.length) this.historyWaiters.shift().reject(closed);
    for (const waiter of this._pending.values()) waiter.reject(closed);
    this._pending.clear();
    while (this._voiceWaiters.length) this._voiceWaiters.shift().reject(closed);
  }

  close() {
    this._wantClose = true;
    this._stop(new FerrovynError({ kind: 'closed', message: 'Client closed' }));
  }

  _requireConnected() {
    if (this.state === 'connected') return;
    if (this.state === 'stopped') throw new FerrovynError({ kind: 'closed', message: 'The client has stopped' });
    throw new FerrovynError({ kind: 'not_connected', message: 'Not connected (reconnecting)' });
  }

  async _pace() {
    if (this.config.waitOnRateLimit) await this.limiter.take();
    else {
      const result = this.limiter.tryTake();
      if (!result.ok) throw new FerrovynError({ kind: 'rate_limited', code: 10003, message: `Sending too quickly; try again in ${result.waitMs} ms`, retryAfterMs: result.waitMs });
    }
  }

  async _send(channelId, outgoing) {
    this._requireConnected();
    const msg = normalizeOutgoing(outgoing);
    const perms = this.session.permissions(channelId, this.session.me.id);
    const lacking = missing(perms, SEND_MESSAGES);
    if (lacking) {
      throw new FerrovynError({ kind: 'forbidden', code: 30001, message: `Missing permission: ${permissionNames(lacking).join(', ')}` });
    }
    if (!msg.text.trim() && msg.embeds.length === 0 && msg.files.length === 0) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Message is empty' });
    }
    if ([...msg.text].length > this.session.textMax) {
      throw new FerrovynError({ kind: 'invalid_argument', message: `Messages are limited to ${this.session.textMax} characters.` });
    }
    if (msg.embeds.length > 10) throw new FerrovynError({ kind: 'invalid_argument', message: 'Up to 10 embeds per message' });
    if (msg.files.length > 10) throw new FerrovynError({ kind: 'invalid_argument', message: 'Up to 10 files per message' });
    if (msg.files.length) this._requirePerm(channelId, ATTACH_FILES);
    await this._pace();
    const uploaded = [];
    for (const file of msg.files) {
      uploaded.push(await this._uploadFile(channelId, file));
    }
    const body = {
      text: msg.text,
      ts: Date.now(),
      embeds: msg.embeds,
    };
    if (uploaded.length) body.files = uploaded;
    if (msg.replyTo) body.reply = { id: idNum(msg.replyTo.id), author: idNum(msg.replyTo.author) };
    const { envelope, skipped } = this.session.sealForChannel(channelId, Buffer.from(JSON.stringify(body)));
    if (msg.mentionUsers.length) envelope.mentions = { users: msg.mentionUsers };
    const frame = this._tag({ t: 'send_message', channel_id: idNum(channelId), envelope });
    if (uploaded.length) frame.attachments = uploaded.map((file) => file.id);
    const failed = this._watch(frame.rid);
    this._sendFrame(frame);
    return { skipped, text: msg.text, failed };
  }

  async _uploadFile(channelId, file) {
    const name = file.name ?? 'file';
    const bytes = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data ?? file.bytes ?? []);
    if (!bytes.length && file.size !== 0) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'File data is empty' });
    }
    return uploadBytes({
      base: httpBase(this.config.url),
      token: this.session.httpToken,
      channelId: idNum(channelId),
      name,
      mime: file.mime ?? guessMime(name),
      bytes,
    });
  }

  async _downloadFile(file) {
    this._requireConnected();
    return downloadBytes({
      base: httpBase(this.config.url),
      token: this.session.httpToken,
      file,
    });
  }

  async _joinVoice(channelId) {
    this._requireConnected();
    this._requirePerm(channelId, CONNECT);
    const joined = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._voiceWaiters = this._voiceWaiters.filter((waiter) => waiter !== entry);
        reject(new FerrovynError({ kind: 'timeout', message: 'The server did not join voice' }));
      }, 15000);
      const entry = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this._voiceWaiters.push(entry);
    });
    joined.catch(() => {});
    const frame = this._tag({ t: 'join_voice', channel_id: idNum(channelId), livekit: true });
    const failed = this._watch(frame.rid);
    try {
      this._sendFrame(frame);
    } catch (err) {
      this._settle(frame.rid, err);
      const waiter = this._voiceWaiters.pop();
      waiter?.reject(err);
      throw err;
    }
    const rejected = failed.then(() => joined);
    rejected.catch(() => {});
    return Promise.race([joined, rejected]);
  }

  async _leaveVoice() {
    this._requireConnected();
    const left = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._voiceLeave?.resolve === resolve) this._voiceLeave = null;
        reject(new FerrovynError({ kind: 'timeout', message: 'The server did not leave voice' }));
      }, 15000);
      this._voiceLeave = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
    left.catch(() => {});
    this._sendFrame(this._tag({ t: 'leave_voice' }));
    return left;
  }

  async _sendAndWait(channelId, outgoing) {
    let entry;
    let timer;
    const echoed = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        this._echoWaiters = this._echoWaiters.filter((waiter) => waiter !== entry);
        reject(new FerrovynError({ kind: 'timeout', message: 'The server did not echo the message' }));
      }, 15000);
      entry = {
        skipped: [],
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      };
      this._echoWaiters.push(entry);
    });
    echoed.catch(() => {});
    try {
      const sent = await this._send(channelId, outgoing);
      entry.skipped = sent.skipped;
      const rejected = sent.failed.then(() => echoed);
      rejected.catch(() => {});
      return await Promise.race([echoed, rejected]);
    } catch (err) {
      clearTimeout(timer);
      this._echoWaiters = this._echoWaiters.filter((waiter) => waiter !== entry);
      throw err;
    }
  }

  _requirePerm(channelId, bit) {
    const perms = this.session.permissions(channelId, this.session.me.id);
    const lacking = missing(perms, bit);
    if (lacking) {
      throw new FerrovynError({ kind: 'forbidden', code: 30001, message: `Missing permission: ${permissionNames(lacking).join(', ')}` });
    }
  }

  async _edit(message, outgoing) {
    this._requireConnected();
    if (message.author.id !== this.user.id) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'A bot can edit only its own message' });
    }
    const msg = normalizeOutgoing(outgoing);
    this._requirePerm(message.channelId, SEND_MESSAGES);
    if (!msg.text.trim() && msg.embeds.length === 0) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Message is empty' });
    }
    if ([...msg.text].length > this.session.textMax) {
      throw new FerrovynError({ kind: 'invalid_argument', message: `Messages are limited to ${this.session.textMax} characters.` });
    }
    if (msg.embeds.length > 10) throw new FerrovynError({ kind: 'invalid_argument', message: 'Up to 10 embeds per message' });
    await this._pace();
    const body = { text: msg.text, ts: Date.now(), embeds: msg.embeds };
    const { envelope } = this.session.sealForChannel(message.channelId, Buffer.from(JSON.stringify(body)));
    let timer;
    let entry;
    const updated = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const waiting = this._editWaiters.get(message.id) ?? [];
        this._editWaiters.set(message.id, waiting.filter((waiter) => waiter !== entry));
        reject(new FerrovynError({ kind: 'timeout', message: 'The server did not echo the edit' }));
      }, 15000);
      entry = {
        resolve: (next) => {
          clearTimeout(timer);
          resolve(next);
        },
      };
      const waiting = this._editWaiters.get(message.id) ?? [];
      waiting.push(entry);
      this._editWaiters.set(message.id, waiting);
    });
    updated.catch(() => {});
    const frame = this._tag({ t: 'edit_message', message_id: idNum(message.id), envelope });
    const failed = this._watch(frame.rid);
    try {
      this._sendFrame(frame);
    } catch (err) {
      this._settle(frame.rid, err);
      clearTimeout(timer);
      const waiting = this._editWaiters.get(message.id) ?? [];
      this._editWaiters.set(message.id, waiting.filter((waiter) => waiter !== entry));
      throw err;
    }
    const rejected = failed.then(() => updated);
    rejected.catch(() => {});
    return Promise.race([updated, rejected]);
  }

  async _delete(message) {
    this._requireConnected();
    if (message.author?.id !== this.user.id) this._requirePerm(message.channelId, MANAGE_MESSAGES);
    await this._pace();
    this._sendFrame(this._tag({ t: 'delete_message', message_id: idNum(message.id) }));
  }

  async _react(messageId, emoji, add) {
    this._requireConnected();
    const cached = this._messages.find((item) => item.id === idStr(messageId));
    if (cached) this._requirePerm(cached.channelId, ADD_REACTIONS);
    await this._pace();
    this._sendFrame(this._tag({ t: 'react', message_id: idNum(messageId), emoji, add }));
  }

  async _setStatus(status) {
    this._requireConnected();
    if (!['online', 'idle', 'dnd', 'invisible'].includes(status)) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Status must be online, idle, dnd, or invisible' });
    }
    this._sendFrame({ t: 'set_status', status });
  }

  async _setActivity(name, options) {
    this._requireConnected();
    this._sendFrame({ t: 'set_activity', activity: activityPayload(name, options) });
  }

  _typing(channelId) {
    this._requireConnected();
    this._requirePerm(channelId, SEND_MESSAGES);
    this._sendFrame({ t: 'typing', channel_id: idNum(channelId) });
  }

  _onUpdated(stored) {
    let body;
    try {
      body = this.session.openMessage(stored);
    } catch {
      return;
    }
    const next = this._publicMessage(stored, body);
    const previous = this._messages.find((item) => item.id === next.id) ?? null;
    this._remember(next);
    this.emit('messageUpdate', previous, next);
    this._queueEvent({ previous, next });
    const waiting = this._editWaiters.get(next.id);
    if (waiting?.length) {
      const waiter = waiting.shift();
      if (!waiting.length) this._editWaiters.delete(next.id);
      waiter.resolve(next);
    }
  }

  _onDeleted(msg) {
    const id = idStr(msg.message_id);
    const cached = this._messages.find((item) => item.id === id);
    this._messages = this._messages.filter((item) => item.id !== id);
    const message = cached ?? new Message(this, {
      id,
      channelId: idStr(msg.channel_id),
      serverId: null,
      author: publicAuthor(null),
      text: '',
    });
    if (!cached) message.text = '';
    this.emit('messageDelete', message);
  }

  _onReaction(msg) {
    const id = idStr(msg.message_id);
    const cached = this._messages.find((item) => item.id === id);
    if (cached) {
      const userId = idStr(msg.user_id);
      let reaction = cached.reactions.find((item) => item.emoji === msg.emoji);
      if (msg.add) {
        if (!reaction) {
          reaction = { emoji: msg.emoji, userIds: [], users: { remove: () => this._react(id, msg.emoji, false) } };
          cached.reactions.push(reaction);
        }
        if (!reaction.userIds.includes(userId)) reaction.userIds.push(userId);
      } else if (reaction) {
        reaction.userIds = reaction.userIds.filter((item) => item !== userId);
        if (reaction.userIds.length === 0) {
          cached.reactions = cached.reactions.filter((item) => item.emoji !== msg.emoji);
        }
      }
    }
    const reaction = { emoji: msg.emoji, messageId: id, users: { remove: () => this._react(id, msg.emoji, false) } };
    const user = publicAuthor(this.session.users.get(idNum(msg.user_id))?.info ?? { id: msg.user_id, username: '', display_name: '' });
    this.emit(msg.add ? 'messageReactionAdd' : 'messageReactionRemove', reaction, user);
  }

  async _setCommands(commands) {
    if (!Array.isArray(commands) || commands.length > 50) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'A bot can register up to 50 commands' });
    }
    const seen = new Set();
    const cleaned = commands.map((c) => {
      if (!commandNameOk(c.name) || seen.has(c.name)) {
        throw new FerrovynError({ kind: 'invalid_argument', message: `Invalid or duplicate command name: ${JSON.stringify(c.name)}` });
      }
      seen.add(c.name);
      const options = (c.options ?? []).map((o) => {
        if (!commandNameOk(o.name)) {
          throw new FerrovynError({ kind: 'invalid_argument', message: `/${c.name} has an invalid option name` });
        }
        const kind = String(o.kind ?? 'string').toLowerCase();
        if (!['string', 'integer', 'boolean', 'user'].includes(kind)) {
          throw new FerrovynError({ kind: 'invalid_argument', message: `/${c.name} has an invalid option kind` });
        }
        return {
          name: o.name,
          description: String(o.description ?? '').slice(0, 100),
          kind,
          required: Boolean(o.required),
        };
      });
      if (options.length > 10) throw new FerrovynError({ kind: 'invalid_argument', message: `/${c.name} has too many options (max 10)` });
      return { name: c.name, description: String(c.description ?? '').slice(0, 100), options };
    });
    this.commands = cleaned;
    if (this.state === 'connected') this._sendFrame({ t: 'set_commands', commands: cleaned });
  }

  trustUserKey(userId) {
    this.session.trustUserKey(userId);
  }

  fetchHistory(channelId, before) {
    this._requireConnected();
    const id = idStr(channelId);
    const pending = new Promise((resolve, reject) => {
      this.historyWaiters.push({ channelId: id, resolve, reject });
    });
    this._sendFrame({
      t: 'fetch_history',
      channel_id: idNum(channelId),
      before: before == null ? null : idNum(before),
    });
    return pending;
  }

  async sendRaw(protocolJson) {
    this._requireConnected();
    const msg = typeof protocolJson === 'string' ? JSON.parse(protocolJson) : protocolJson;
    if (['send_message', 'edit_message', 'react', 'report'].includes(msg.t)) await this._pace();
    this._sendFrame(msg);
  }

  toJSON() {
    return { me: this.me, state: this.state ?? 'offline' };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return this.toString();
  }

  toString() {
    return `Client { me: ${this.me?.username ?? 'offline'} }`;
  }
}
