import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { parseConfig } from './config.js';
import { loadOrCreateIdentity } from './keys.js';
import { Session, scrub } from './session.js';
import { TokenBucket } from './ratelimit.js';
import { reconnectDelay } from './backoff.js';
import { Redactor } from './redact.js';
import { FerrovynError, errorFromLogin, errorFromServer, isPermanent } from './errors.js';
import { SEND_MESSAGES, missing, permissionNames } from './perms.js';
import { idNum, idStr, stringifyIds } from './ids.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wsUrl(url) {
  return `${url}${url.includes('?') ? '&' : '?'}categories=1`;
}

function commandNameOk(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 32 && /^[a-z0-9_-]+$/.test(name);
}

function normalizeOutgoing(input) {
  if (typeof input === 'string') return { text: input, embeds: [], mentionUsers: [], replyTo: null };
  if (!input || typeof input !== 'object') return { text: String(input ?? ''), embeds: [], mentionUsers: [], replyTo: null };
  const embeds = input.embeds ?? (input.embed ? [input.embed] : []);
  return {
    text: input.text ?? '',
    embeds,
    mentionUsers: (input.mentionUsers ?? input.mention_users ?? []).map(idNum),
    replyTo: input.replyTo ?? input.reply_to ?? null,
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
  constructor() {
    super();
    this.me = null;
    this._queue = [];
    this._waiters = [];
    this._closed = false;
  }

  static async connect(options) {
    const client = new Client();
    await client._start(options);
    return client;
  }

  async _start(options) {
    this.config = parseConfig(options);
    this.redactor = new Redactor(this.config.token);
    this.identity = loadOrCreateIdentity(this.config.keysPath);
    this.session = new Session({ url: this.config.url, pinsPath: this.config.pinsPath, identity: this.identity });
    this.limiter = new TokenBucket(5, 1);
    this.state = 'reconnecting';
    this.commands = [];
    this.historyWaiters = [];
    this._wantClose = false;
    this._resumed = false;
    await this._login(false);
    this._supervise();
  }

  _emitEvent(event) {
    const payload = stringifyIds(event);
    this.emit(payload.type, payload);
    this.emit('event', payload);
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
      this.me = stringifyIds({
        id: reply.me.id,
        username: reply.me.username,
        displayName: reply.me.display_name,
        bot: true,
      });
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
      case 'error':
        this._emitEvent({ type: 'serverError', error: this.redactor.error(errorFromServer(msg.message, msg.code ?? 0)).toJSON() });
        return;
      case 'suspended':
        this._stop(new FerrovynError({ kind: 'auth', message: 'This bot account was suspended' }));
        return;
      case 'server_added':
        this.session.ingestServer(msg.server);
        this._emitEvent({ type: 'serverAdded', server: msg.server });
        return;
      case 'server_sync':
        this.session.ingestServer(msg.server);
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      case 'server_removed':
        this.session.dropServer(msg.server_id);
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
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
        return;
      }
      case 'member_left': {
        const server = this.session.servers.get(idNum(msg.server_id));
        if (server) server.members = (server.members ?? []).filter((m) => idNum(m.user.id) !== idNum(msg.user_id));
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
      case 'history':
        this._onHistory(msg);
        return;
      case 'auth_ok':
        return;
      default:
        this._emitEvent({ type: 'raw', msg: scrub(msg) });
    }
  }

  _publicMessage(stored, body) {
    const user = this.session.users.get(idNum(stored.sender_id))?.info;
    const sid = this.session.channelServer.get(idNum(stored.channel_id));
    return {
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
      })),
      replyTo: body.reply ? stringifyIds(body.reply) : null,
      created: stored.created,
      edited: stored.edited ?? null,
    };
  }

  _onStored(stored, fromHistory) {
    const me = idNum(this.session.me.id);
    if (idNum(stored.sender_id) === me && !this.config.receiveOwnMessages && !fromHistory) return null;
    let body;
    try {
      body = this.session.openMessage(stored);
    } catch (err) {
      if (String(err.message).includes('MLS')) {
        this._emitEvent({ type: 'serverError', error: { kind: 'crypto', code: 0, message: err.message } });
      }
      return null;
    }
    const message = this._publicMessage(stored, body);
    if (body.command && idNum(body.command.bot) === me && !message.author.bot) {
      const command = {
        name: body.command.name,
        args: stringifyIds(body.command.args ?? {}),
        channelId: message.channelId,
        serverId: message.serverId,
        messageId: message.id,
        user: message.author,
      };
      command.argStr = (name) => (typeof command.args[name] === 'string' ? command.args[name] : undefined);
      command.argInt = (name) => {
        const v = command.args[name];
        if (typeof v === 'number') return v;
        if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
        return undefined;
      };
      command.argBool = (name) => {
        const v = command.args[name];
        if (typeof v === 'boolean') return v;
        if (typeof v === 'string') return ['true', 'yes', '1'].includes(v);
        return undefined;
      };
      if (!fromHistory) this._emitEvent({ type: 'command', command });
      return message;
    }
    if (body.command) return message;
    if (!fromHistory) this._emitEvent({ type: 'message', message });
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

  async send(channelId, outgoing) {
    this._requireConnected();
    const msg = normalizeOutgoing(outgoing);
    const perms = this.session.permissions(channelId, this.session.me.id);
    const lacking = missing(perms, SEND_MESSAGES);
    if (lacking) {
      throw new FerrovynError({ kind: 'forbidden', code: 30001, message: `Missing permission: ${permissionNames(lacking).join(', ')}` });
    }
    if (!msg.text.trim() && msg.embeds.length === 0) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Message is empty' });
    }
    if ([...msg.text].length > this.session.textMax) {
      throw new FerrovynError({ kind: 'invalid_argument', message: `Messages are limited to ${this.session.textMax} characters.` });
    }
    if (msg.embeds.length > 10) throw new FerrovynError({ kind: 'invalid_argument', message: 'Up to 10 embeds per message' });
    await this._pace();
    const body = {
      text: msg.text,
      ts: Date.now(),
      embeds: msg.embeds,
    };
    if (msg.replyTo) body.reply = { id: idNum(msg.replyTo.id), author: idNum(msg.replyTo.author) };
    const { envelope, skipped } = this.session.sealForChannel(channelId, Buffer.from(JSON.stringify(body)));
    if (msg.mentionUsers.length) envelope.mentions = { users: msg.mentionUsers };
    this._sendFrame({ t: 'send_message', channel_id: idNum(channelId), envelope });
    return { skipped };
  }

  async reply(message, outgoing) {
    const msg = normalizeOutgoing(outgoing);
    msg.replyTo = { id: message.id, author: message.author?.id ?? message.author };
    return this.send(message.channelId, msg);
  }

  async respond(command, outgoing) {
    const msg = normalizeOutgoing(outgoing);
    msg.replyTo = { id: command.messageId, author: command.user.id };
    return this.send(command.channelId, msg);
  }

  async setCommands(commands) {
    this._requireConnected();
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
    this._sendFrame({ t: 'set_commands', commands: cleaned });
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
