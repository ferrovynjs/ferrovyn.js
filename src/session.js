import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { verifyPublicIdentity } from './crypto.js';
import { ADD_REACTIONS, ATTACH_FILES, channelPermissions, CONNECT, SEND_MESSAGES, VIEW_CHANNEL } from './perms.js';
import { idNum, idStr } from './ids.js';
import { FerrovynError } from './errors.js';

// Older call signals are refused, so a recorded one can't be replayed later.
const SIGNAL_MAX_AGE_MS = 120000;
const SECRET_FIELDS = new Set(['http_token', 'token', 'appeal', 'secret', 'codes', 'uri']);

export function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_FIELDS.has(k)) continue;
    out[k] = scrub(v);
  }
  return out;
}

export class Session {
  constructor({ url, pinsPath, identity }) {
    this.url = url;
    this.pinsPath = pinsPath;
    this.identity = identity;
    this.me = null;
    this.httpToken = '';
    this.mlsEnabled = false;
    this.users = new Map();
    this.servers = new Map();
    this.channels = new Map();
    this.channelServer = new Map();
    this.channelOverrides = new Map();
    this.dmMembers = new Map();
    this.pins = this.loadPins();
    this.textMax = 10000;
  }

  loadPins() {
    try {
      return JSON.parse(readFileSync(this.pinsPath, 'utf8'));
    } catch {
      return {};
    }
  }

  savePins() {
    const tmp = `${this.pinsPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.pins, null, 2)}\n`);
    renameSync(tmp, this.pinsPath);
  }

  pinKey(username) {
    return `${this.url}|${String(username).toLowerCase()}`;
  }

  learnUser(info) {
    let keys = null;
    try {
      keys = verifyPublicIdentity(info.sign_pk, info.dh_pk, info.key_sig);
    } catch {
      keys = null;
    }
    const isMe = this.me && idNum(this.me.id) === idNum(info.id);
    let trust = 'invalid';
    if (keys && isMe) {
      trust = Buffer.compare(keys.signPk, this.identity.signPk()) === 0 && Buffer.compare(keys.dhPk, this.identity.dhPk()) === 0
        ? 'trusted'
        : 'invalid';
    } else if (keys) {
      const key = this.pinKey(info.username);
      const pinned = this.pins[key];
      if (pinned && pinned === info.sign_pk) trust = 'trusted';
      else if (pinned) trust = 'changed';
      else {
        this.pins[key] = info.sign_pk;
        this.savePins();
        trust = 'trusted';
      }
    }
    const prev = this.users.get(idNum(info.id))?.trust;
    this.users.set(idNum(info.id), { info, keys, trust });
    if (trust !== 'trusted' && prev !== trust) {
      return { userId: idStr(info.id), username: info.username, trust };
    }
    return null;
  }

  ingestServer(server) {
    const sid = idNum(server.id);
    this.dropServer(sid);
    this.servers.set(sid, server);
    for (const member of server.members ?? []) this.learnUser(member.user);
    for (const channel of server.channels ?? []) {
      const cid = idNum(channel.id);
      this.channels.set(cid, channel);
      this.channelServer.set(cid, sid);
      this.channelOverrides.set(cid, channel.overrides ?? []);
    }
  }

  dropServer(serverId) {
    const sid = idNum(serverId);
    this.servers.delete(sid);
    for (const [cid, owner] of [...this.channelServer.entries()]) {
      if (owner === sid) this.dropChannel(cid);
    }
  }

  dropChannel(channelId) {
    const cid = idNum(channelId);
    this.channels.delete(cid);
    this.channelServer.delete(cid);
    this.channelOverrides.delete(cid);
    this.dmMembers.delete(cid);
  }

  ingestDm(dm) {
    const cid = idNum(dm.channel.id);
    this.channels.set(cid, dm.channel);
    this.dmMembers.set(cid, new Set((dm.members ?? []).map((m) => idNum(m.user.id))));
    for (const member of dm.members ?? []) this.learnUser(member.user);
  }

  applyAuthOk(msg) {
    this.httpToken = msg.http_token ?? '';
    this.mlsEnabled = Boolean(msg.mls_enabled);
    this.me = msg.me;
    this.learnUser(msg.me);
    this.servers.clear();
    this.channels.clear();
    this.channelServer.clear();
    this.channelOverrides.clear();
    this.dmMembers.clear();
    for (const server of msg.servers ?? []) this.ingestServer(server);
    for (const dm of msg.dms ?? []) this.ingestDm(dm);
    const textMax = msg.entitlements?.perks?.text_max;
    if (textMax) this.textMax = textMax;
  }

  memberRoles(server, userId) {
    const member = (server.members ?? []).find((m) => idNum(m.user.id) === idNum(userId));
    return member ? member.roles ?? [] : null;
  }

  permissions(channelId, userId) {
    const cid = idNum(channelId);
    if (this.dmMembers.has(cid)) {
      return this.dmMembers.get(cid).has(idNum(userId)) ? (VIEW_CHANNEL | SEND_MESSAGES | CONNECT | ADD_REACTIONS | ATTACH_FILES | (1 << 14)) : 0;
    }
    const sid = this.channelServer.get(cid);
    const server = this.servers.get(sid);
    if (!server) throw new FerrovynError({ kind: 'not_found', message: 'Unknown channel' });
    const roles = this.memberRoles(server, userId);
    if (!roles) return 0;
    return channelPermissions(
      { ownerId: server.owner_id, everyone: server.everyone, roles: server.roles ?? [] },
      userId,
      roles,
      this.channelOverrides.get(cid) ?? [],
    );
  }

  audience(channelId) {
    const cid = idNum(channelId);
    if (this.dmMembers.has(cid)) return [...this.dmMembers.get(cid)];
    const sid = this.channelServer.get(cid);
    const server = this.servers.get(sid);
    if (!server) return null;
    const ids = [];
    for (const member of server.members ?? []) {
      const uid = idNum(member.user.id);
      if (this.permissions(cid, uid) & VIEW_CHANNEL) ids.push(uid);
    }
    return ids;
  }

  sealForChannel(channelId, plaintext) {
    if (this.mlsEnabled) {
      throw new FerrovynError({ kind: 'crypto', message: 'This server requires MLS encryption, which ferrovyn.js does not support' });
    }
    const me = idNum(this.me.id);
    const members = this.audience(channelId);
    if (!members) throw new FerrovynError({ kind: 'not_found', message: 'Unknown channel' });
    const recipients = [];
    const skipped = [];
    for (const uid of members) {
      const user = this.users.get(uid);
      if (user?.trust === 'trusted' && user.keys) recipients.push([uid, user.keys.dhPk]);
      else if (user) skipped.push(user.info.username);
    }
    if (!recipients.some(([id]) => id === me)) recipients.push([me, this.identity.dhPk()]);
    const envelope = this.identity.seal(me, `msg:${idNum(channelId)}`, plaintext, recipients);
    return { envelope, skipped };
  }

  openMessage(stored) {
    if (stored.envelope?.mls || stored.envelope?.v === 2) {
      throw new FerrovynError({ kind: 'crypto', message: 'MLS envelope: ferrovyn.js cannot decrypt MLS messages' });
    }
    if (idNum(stored.envelope.sender) !== idNum(stored.sender_id)) throw new Error('sender mismatch');
    const user = this.users.get(idNum(stored.sender_id));
    if (!user) throw new Error('unknown sender');
    if (user.trust === 'changed') throw new Error("this person's security key changed");
    if (user.trust !== 'trusted' || !user.keys) throw new Error("this person's security keys are invalid");
    const pt = this.identity.open(idNum(this.me.id), `msg:${idNum(stored.channel_id)}`, stored.envelope, user.keys.signPk);
    return JSON.parse(Buffer.from(pt).toString('utf8'));
  }

  // Call signals (voice keys) are sealed for one person.
  sealSignal(userId, data) {
    const me = idNum(this.me.id);
    const to = idNum(userId);
    const user = this.users.get(to);
    if (user?.trust !== 'trusted' || !user.keys) {
      throw new FerrovynError({
        kind: 'crypto',
        message: `Can't send voice keys to ${user?.info.username ?? `user ${idStr(to)}`}: their security key is not trusted`,
      });
    }
    return this.identity.seal(me, `sig:${me}:${to}`, Buffer.from(JSON.stringify({ ts: Date.now(), data })), [[to, user.keys.dhPk]]);
  }

  openSignal({ from: sender, envelope }) {
    const from = idNum(sender);
    if (idNum(envelope.sender) !== from) throw new Error('sender mismatch');
    const user = this.users.get(from);
    if (user?.trust !== 'trusted' || !user.keys) throw new Error('sender is not trusted');
    const me = idNum(this.me.id);
    const body = JSON.parse(this.identity.open(me, `sig:${from}:${me}`, envelope, user.keys.signPk).toString('utf8'));
    if (!Number.isFinite(body?.ts) || Math.abs(Date.now() - body.ts) > SIGNAL_MAX_AGE_MS) throw new Error('signal is stale');
    return body.data;
  }

  trustUserKey(userId) {
    const user = this.users.get(idNum(userId));
    if (!user) throw new FerrovynError({ kind: 'not_found', message: 'Unknown user' });
    this.pins[this.pinKey(user.info.username)] = user.info.sign_pk;
    this.savePins();
    user.trust = 'trusted';
    try {
      user.keys = verifyPublicIdentity(user.info.sign_pk, user.info.dh_pk, user.info.key_sig);
    } catch {
      user.trust = 'invalid';
    }
  }

  toJSON() {
    return { me: this.me ? { id: idStr(this.me.id), username: this.me.username } : null };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return 'Session { keys: [redacted] }';
  }
}
