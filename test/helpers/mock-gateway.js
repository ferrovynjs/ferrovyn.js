import { WebSocketServer } from 'ws';
import { Identity, verifyAuth, verifyPublicIdentity } from '../../src/crypto.js';

export function userInfo(id, identity, username, extra = {}) {
  return {
    id,
    username,
    display_name: extra.display_name ?? username,
    tag: 1,
    sign_pk: identity.signPkB64(),
    dh_pk: identity.dhPkB64(),
    key_sig: identity.keySig(),
    bot: extra.bot ?? false,
    about: '',
    custom_status: '',
    created: 0,
  };
}

export async function startMockGateway({ botId = 4242, tokenSecret = 'test-secret-value' } = {}) {
  const person = Identity.generate();
  const token = `${botId}.${tokenSecret}`;
  const sockets = new Set();
  let botIdentity = null;
  let commands = [];
  const history = [];
  let nextMessageId = 100;
  let lastBotEnvelope = null;
  let lastActivity = undefined;
  let lastStatus = null;
  let echoDelayMs = 0;
  let voicePeers = [];
  let voiceStates = [];
  const frames = [];
  const refused = [];
  const ignored = new Set();

  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.on('listening', resolve));
  const { port } = wss.address();
  const url = `ws://127.0.0.1:${port}/ws`;

  function snapshot(botUser) {
    const channel = {
      id: 42,
      server_id: 9,
      name: 'general',
      kind: 'text',
      position: 0,
      overrides: [],
    };
    return {
      t: 'auth_ok',
      me: botUser,
      servers: [{
        id: 9,
        name: 'Lab',
        owner_id: 1001,
        everyone: 37870727,
        roles: [],
        channels: [channel],
        members: [
          { user: userInfo(1001, person, 'alice'), status: 'online', roles: [] },
          { user: botUser, status: 'online', roles: [] },
        ],
        voice: voiceStates,
      }],
      dms: [],
      relationships: [],
      unread: [],
      ice_servers: [],
      http_token: 'secret-http-token-value',
      mls_enabled: false,
    };
  }

  wss.on('connection', (socket) => {
    sockets.add(socket);
    const nonce = Buffer.alloc(32, 7).toString('base64');
    socket.send(JSON.stringify({ t: 'challenge', nonce, server_name: 'mock', protocol: 3, signup: {} }));
    socket.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      frames.push(msg);
      const ack = (extra = {}) => {
        if (msg.rid) socket.send(JSON.stringify({ t: 'ack', rid: msg.rid, ...extra }));
      };
      if (ignored.has(msg.t)) return;
      if (refused.includes(msg.t)) {
        refused.splice(refused.indexOf(msg.t), 1);
        socket.send(JSON.stringify({ t: 'error', message: 'refused', code: 30001, rid: msg.rid }));
        return;
      }
      if (msg.t === 'bot_auth') {
        try {
          verifyPublicIdentity(msg.sign_pk, msg.dh_pk, msg.key_sig);
        } catch {
          socket.send(JSON.stringify({ t: 'error', message: 'Bot signature invalid', code: 20040 }));
          return;
        }
        if (msg.token !== token || !verifyAuth(msg.sign_pk, nonce, `bot#${botId}`, msg.sig)) {
          socket.send(JSON.stringify({ t: 'error', message: 'Invalid bot token', code: 20003 }));
          return;
        }
        botIdentity = { sign_pk: msg.sign_pk, dh_pk: msg.dh_pk, key_sig: msg.key_sig };
        const botUser = {
          id: botId,
          username: 'pingbot',
          display_name: 'Ping Bot',
          tag: 1,
          sign_pk: msg.sign_pk,
          dh_pk: msg.dh_pk,
          key_sig: msg.key_sig,
          bot: true,
          about: '',
          custom_status: '',
          created: 0,
        };
        socket.send(JSON.stringify(snapshot(botUser)));
        return;
      }
      if (msg.t === 'ping') {
        socket.send(JSON.stringify({ t: 'pong' }));
        return;
      }
      if (msg.t === 'set_commands') {
        commands = msg.commands;
        ack();
        return;
      }
      if (msg.t === 'send_message') {
        lastBotEnvelope = msg.envelope;
        const stored = {
          id: nextMessageId++,
          channel_id: msg.channel_id,
          sender_id: botId,
          created: Date.now(),
          edited: null,
          envelope: msg.envelope,
          reactions: [],
        };
        history.push(stored);
        ack({ message_id: stored.id });
        const echo = () => {
          for (const peer of sockets) peer.send(JSON.stringify({ t: 'message', message: stored }));
        };
        if (echoDelayMs) setTimeout(echo, echoDelayMs);
        else echo();
        return;
      }
      if (msg.t === 'edit_message') {
        const stored = history.find((item) => item.id === msg.message_id);
        if (stored) {
          stored.envelope = msg.envelope;
          stored.edited = Date.now();
          for (const peer of sockets) peer.send(JSON.stringify({ t: 'message_updated', message: stored }));
        }
        ack();
        return;
      }
      if (msg.t === 'delete_message') {
        const index = history.findIndex((item) => item.id === msg.message_id);
        const stored = index === -1 ? null : history.splice(index, 1)[0];
        const channelId = stored?.channel_id ?? 42;
        for (const peer of sockets) peer.send(JSON.stringify({ t: 'message_deleted', channel_id: channelId, message_id: msg.message_id }));
        ack();
        return;
      }
      if (msg.t === 'react') {
        const stored = history.find((item) => item.id === msg.message_id);
        if (stored) {
          stored.reactions = stored.reactions ?? [];
          let reaction = stored.reactions.find((item) => item.emoji === msg.emoji);
          if (!reaction) {
            reaction = { emoji: msg.emoji, users: [] };
            stored.reactions.push(reaction);
          }
          if (msg.add && !reaction.users.includes(botId)) reaction.users.push(botId);
          if (!msg.add) reaction.users = reaction.users.filter((id) => id !== botId);
        }
        for (const peer of sockets) {
          peer.send(JSON.stringify({
            t: 'reaction_update',
            channel_id: stored?.channel_id ?? 42,
            message_id: msg.message_id,
            emoji: msg.emoji,
            user_id: botId,
            add: msg.add,
          }));
        }
        ack();
        return;
      }
      if (msg.t === 'typing') return;
      if (msg.t === 'set_status') {
        lastStatus = msg.status;
        return;
      }
      if (msg.t === 'set_activity') {
        lastActivity = msg.activity ?? null;
        return;
      }
      if (msg.t === 'fetch_history') {
        socket.send(JSON.stringify({
          t: 'history',
          channel_id: msg.channel_id,
          messages: history.filter((m) => m.channel_id === msg.channel_id),
          users: [],
          has_more: false,
        }));
        return;
      }
      if (msg.t === 'resume') {
        for (const stored of history.filter((item) => item.created > msg.since)) {
          socket.send(JSON.stringify({ t: 'message', message: stored }));
        }
        socket.send(JSON.stringify({ t: 'resumed', truncated: false }));
        ack();
        return;
      }
      if (msg.t === 'join_voice') {
        socket.send(JSON.stringify({
          t: 'voice_joined',
          channel_id: msg.channel_id,
          peers: voicePeers,
          livekit: { url: 'wss://livekit.test', token: 'lk-token', region: 'test' },
        }));
        ack();
        return;
      }
      if (msg.t === 'leave_voice') {
        // The server only acks a leave. voice_left means it removed the bot itself.
        ack();
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    url,
    token,
    person,
    botId,
    channelId: 42,
    get commands() { return commands; },
    get frames() { return frames; },
    lastActivity() { return lastActivity; },
    lastStatus() { return lastStatus; },
    setVoicePeers(ids) { voicePeers = ids; },
    setVoiceStates(states) { voiceStates = states; },
    delayEcho(ms) { echoDelayMs = ms; },
    refuseNext(type) { refused.push(type); },
    ignore(type) { ignored.add(type); },
    emitServerSync(server) {
      for (const peer of sockets) peer.send(JSON.stringify({ t: 'server_sync', server }));
    },
    emitError(message) {
      for (const peer of sockets) peer.send(JSON.stringify({ t: 'error', message, code: 30004 }));
    },
    emitTyping() {
      for (const peer of sockets) peer.send(JSON.stringify({ t: 'typing', channel_id: 42, user_id: 1001 }));
    },
    emitDelete(channelId, messageId) {
      for (const peer of sockets) peer.send(JSON.stringify({ t: 'message_deleted', channel_id: Number(channelId), message_id: Number(messageId) }));
    },
    async sendFromPerson(envelope) {
      const stored = {
        id: nextMessageId++,
        channel_id: 42,
        sender_id: 1001,
        created: Date.now(),
        edited: null,
        envelope,
        reactions: [],
      };
      history.push(stored);
      for (const peer of sockets) peer.send(JSON.stringify({ t: 'message', message: stored }));
      return stored;
    },
    recipients() {
      if (!botIdentity) throw new Error('bot has not logged in');
      return [
        [1001, person.dhPk()],
        [botId, Buffer.from(botIdentity.dh_pk, 'base64')],
      ];
    },
    lastBotEnvelope() {
      if (!lastBotEnvelope) throw new Error('bot has not sent a message');
      return lastBotEnvelope;
    },
    async close() {
      for (const socket of sockets) socket.close();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}
