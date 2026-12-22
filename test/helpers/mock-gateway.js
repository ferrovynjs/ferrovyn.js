import { WebSocketServer } from 'ws';
import { Identity, verifyAuth, verifyPublicIdentity } from '../../src/crypto.js';

function userInfo(id, identity, username, extra = {}) {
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
        voice: [],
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
        for (const peer of sockets) peer.send(JSON.stringify({ t: 'message', message: stored }));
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
