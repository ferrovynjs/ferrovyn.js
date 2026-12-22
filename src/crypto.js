import { randomBytes } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const AUTH_DOMAIN = Buffer.from('ferrite-auth-v1\0');
const KEYBIND_DOMAIN = Buffer.from('ferrite-keybind-v1\0');
const ENVELOPE_DOMAIN = Buffer.from('ferrite-envelope-v1\0');
const CONTENT_DOMAIN = Buffer.from('ferrite-content-v1\0');
const WRAP_DOMAIN = Buffer.from('ferrite-wrap-v1\0');
const FINGERPRINT_DOMAIN = Buffer.from('ferrite-fingerprint-v1\0');
const ENVELOPE_VERSION = 1;

export class CryptoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CryptoError';
  }
}

function fail(message) {
  throw new CryptoError(message);
}

export function b64encode(bytes) {
  return Buffer.from(bytes).toString('base64');
}

export function b64decode(text, what = 'value') {
  if (typeof text !== 'string' || text.length === 0) fail(`${what}: bad base64`);
  const buf = Buffer.from(text, 'base64');
  if (buf.length === 0 && text.replace(/=+$/, '').length > 0) fail(`${what}: bad base64`);
  return buf;
}

function decodeFixed(text, n, what) {
  const buf = b64decode(text, what);
  if (buf.length !== n) fail(`${what}: wrong length`);
  return buf;
}

function u64le(n) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(n));
  return buf;
}

function i64le(n) {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64LE(BigInt(n));
  return buf;
}

function pushLp(parts, data) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  parts.push(u64le(bytes.length), bytes);
}

function concat(parts) {
  return Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
}

export function authMessage(nonceB64, username) {
  const parts = [AUTH_DOMAIN];
  pushLp(parts, Buffer.from(nonceB64, 'utf8'));
  pushLp(parts, Buffer.from(String(username).toLowerCase(), 'utf8'));
  return concat(parts);
}

function keybindMessage(dhPk) {
  return concat([KEYBIND_DOMAIN, dhPk]);
}

function contentAad(context, sender) {
  const parts = [CONTENT_DOMAIN];
  pushLp(parts, Buffer.from(context, 'utf8'));
  parts.push(i64le(sender));
  return concat(parts);
}

function deriveKek(shared, ephPk, rpk, rid) {
  const info = concat([WRAP_DOMAIN, rpk, i64le(rid)]);
  return Buffer.from(hkdf(sha256, shared, ephPk, info, 32));
}

function transcript(context, sender, ephPk, nonce, ct, keys) {
  const h = sha256.create();
  h.update(ENVELOPE_DOMAIN);
  h.update(u64le(Buffer.byteLength(context)));
  h.update(Buffer.from(context, 'utf8'));
  h.update(i64le(sender));
  h.update(ephPk);
  h.update(nonce);
  h.update(u64le(ct.length));
  h.update(ct);
  h.update(u64le(keys.length));
  for (const [rid, n, k] of keys) {
    h.update(i64le(rid));
    h.update(u64le(n.length));
    h.update(n);
    h.update(u64le(k.length));
    h.update(k);
  }
  return Buffer.from(h.digest());
}

function fingerprintRaw(signPk, dhPk) {
  const d = sha256(concat([FINGERPRINT_DOMAIN, signPk, dhPk]));
  const groups = [];
  for (let i = 0; i < 20; i += 2) {
    groups.push(Buffer.from(d.slice(i, i + 2)).toString('hex').toUpperCase());
  }
  return groups.join(' ');
}

function aeadEncrypt(key, nonce, plaintext, aad) {
  return Buffer.from(xchacha20poly1305(key, nonce, aad).encrypt(plaintext));
}

function aeadDecrypt(key, nonce, ciphertext, aad) {
  try {
    return Buffer.from(xchacha20poly1305(key, nonce, aad).decrypt(ciphertext));
  } catch {
    fail('decryption failed');
  }
}

function sharedSecret(secret, publicKey) {
  const shared = Buffer.from(x25519.getSharedSecret(secret, publicKey));
  if (shared.every((b) => b === 0)) fail('recipient key is invalid');
  return shared;
}

function sign(secret, message) {
  return Buffer.from(ed25519.sign(message, secret));
}

function verify(publicKey, message, signature) {
  try {
    return ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

export function verifyPublicIdentity(signPkB64, dhPkB64, keySigB64) {
  const signPk = decodeFixed(signPkB64, 32, 'sign_pk');
  const dhPk = decodeFixed(dhPkB64, 32, 'dh_pk');
  const sig = decodeFixed(keySigB64, 64, 'key_sig');
  if (!verify(signPk, keybindMessage(dhPk), sig)) fail('key binding signature invalid');
  return {
    signPk,
    dhPk,
    fingerprint: fingerprintRaw(signPk, dhPk),
  };
}

export function verifyAuth(signPkB64, nonceB64, username, sigB64) {
  try {
    const pk = decodeFixed(signPkB64, 32, 'pk');
    const sig = decodeFixed(sigB64, 64, 'sig');
    return verify(pk, authMessage(nonceB64, username), sig);
  } catch {
    return false;
  }
}

export class Identity {
  constructor(signSk, dhSk) {
    this.signSk = Buffer.from(signSk);
    this.dhSk = Buffer.from(dhSk);
    this.signPkBytes = Buffer.from(ed25519.getPublicKey(this.signSk));
    this.dhPkBytes = Buffer.from(x25519.getPublicKey(this.dhSk));
  }

  static generate() {
    return new Identity(randomBytes(32), randomBytes(32));
  }

  static fromFile(file) {
    if (!file || file.version !== 1) fail("isn't a Ferrovyn key file");
    return new Identity(decodeFixed(file.sign_sk, 32, 'sign_sk'), decodeFixed(file.dh_sk, 32, 'dh_sk'));
  }

  toFile() {
    return {
      version: 1,
      sign_sk: b64encode(this.signSk),
      dh_sk: b64encode(this.dhSk),
    };
  }

  signPk() {
    return this.signPkBytes;
  }

  dhPk() {
    return this.dhPkBytes;
  }

  signPkB64() {
    return b64encode(this.signPkBytes);
  }

  dhPkB64() {
    return b64encode(this.dhPkBytes);
  }

  keySig() {
    return b64encode(sign(this.signSk, keybindMessage(this.dhPkBytes)));
  }

  fingerprint() {
    return fingerprintRaw(this.signPkBytes, this.dhPkBytes);
  }

  signAuth(nonceB64, username) {
    return b64encode(sign(this.signSk, authMessage(nonceB64, username)));
  }

  toJSON() {
    return { fingerprint: this.fingerprint() };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `Identity { fingerprint: ${this.fingerprint()} }`;
  }

  seal(sender, context, plaintext, recipients) {
    if (!recipients.length) fail('no recipients');
    const cek = randomBytes(32);
    const nonce = randomBytes(24);
    const aad = contentAad(context, sender);
    const ct = aeadEncrypt(cek, nonce, Buffer.from(plaintext), aad);

    const ephSk = randomBytes(32);
    const ephPk = Buffer.from(x25519.getPublicKey(ephSk));
    const keys = [];
    for (const [rid, rpk] of recipients) {
      const shared = sharedSecret(ephSk, rpk);
      const kek = deriveKek(shared, ephPk, rpk, rid);
      const wnonce = randomBytes(24);
      const wrapped = aeadEncrypt(kek, wnonce, cek, nonce);
      keys.push([rid, wnonce, wrapped]);
    }

    const digest = transcript(context, sender, ephPk, nonce, ct, keys);
    const sig = sign(this.signSk, digest);
    return {
      v: ENVELOPE_VERSION,
      sender,
      eph_pk: b64encode(ephPk),
      nonce: b64encode(nonce),
      ct: b64encode(ct),
      keys: keys.map(([recipient, n, k]) => ({
        recipient,
        nonce: b64encode(n),
        key: b64encode(k),
      })),
      sig: b64encode(sig),
    };
  }

  open(me, context, env, senderSignPk) {
    if (env?.mls) fail('MLS envelope');
    if (env?.v !== ENVELOPE_VERSION) fail('unsupported envelope version');
    const ephPk = decodeFixed(env.eph_pk, 32, 'eph_pk');
    const nonce = decodeFixed(env.nonce, 24, 'nonce');
    const ct = b64decode(env.ct, 'ct');
    const sig = decodeFixed(env.sig, 64, 'sig');
    const keys = (env.keys || []).map((k) => [
      Number(k.recipient),
      b64decode(k.nonce, 'key nonce'),
      b64decode(k.key, 'wrapped key'),
    ]);
    const digest = transcript(context, env.sender, ephPk, nonce, ct, keys);
    if (!verify(senderSignPk, digest, sig)) fail('signature check failed');

    const wrapped = keys.find(([rid]) => rid === Number(me));
    if (!wrapped) fail('not encrypted for you');
    const [, wnonce, wrappedKey] = wrapped;
    if (wnonce.length !== 24) fail('key nonce: wrong length');
    const shared = sharedSecret(this.dhSk, ephPk);
    const kek = deriveKek(shared, ephPk, this.dhPkBytes, me);
    let cek;
    try {
      cek = aeadDecrypt(kek, wnonce, wrappedKey, nonce);
    } catch {
      fail('could not unwrap key');
    }
    if (cek.length !== 32) fail('content key: wrong length');
    return aeadDecrypt(cek, nonce, ct, contentAad(context, env.sender));
  }
}
