import { createHash, randomBytes, verify, createPublicKey } from 'node:crypto';
import { FerrovynError } from './errors.js';

export const EVENT_TOLERANCE_MS = 5 * 60 * 1000;

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function enc(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function randomState() {
  return b64url(randomBytes(16));
}

export function pkceChallenge(verifier) {
  return b64url(createHash('sha256').update(verifier).digest());
}

export function createPkce(verifier = b64url(randomBytes(32))) {
  const ok = /^[A-Za-z0-9._~-]{43,128}$/.test(verifier);
  if (!ok) throw new FerrovynError({ kind: 'invalid_argument', message: 'A PKCE verifier is 43-128 characters of A-Z a-z 0-9 - . _ ~' });
  return { verifier, challenge: pkceChallenge(verifier), method: 'S256' };
}

export function authorizeUrl(site, request) {
  const scopes = request.scopes ?? [];
  const query = [['client_id', request.clientId]];
  if (scopes.some((scope) => scope !== 'bot')) query.push(['response_type', 'code']);
  if (request.redirectUri) query.push(['redirect_uri', request.redirectUri]);
  if (scopes.length) query.push(['scope', scopes.join(' ')]);
  if (request.state) query.push(['state', request.state]);
  if (request.codeChallenge) {
    query.push(['code_challenge', request.codeChallenge]);
    query.push(['code_challenge_method', 'S256']);
  }
  if (request.permissions != null) query.push(['permissions', String(request.permissions)]);
  return `${String(site).replace(/\/$/, '')}/oauth2/authorize?${query.map(([k, v]) => `${k}=${enc(v)}`).join('&')}`;
}

async function form(url, fields) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value != null && value !== '') body.set(key, String(value));
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await resp.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  if (!resp.ok) {
    const code = json.error ?? 'server_error';
    const kind = code === 'invalid_client' || code === 'invalid_grant' || code === 'invalid_token' ? 'auth'
      : code === 'insufficient_scope' ? 'forbidden'
      : resp.status === 429 ? 'rate_limited' : 'server';
    throw new FerrovynError({
      kind,
      message: json.error_description ? `${code}: ${json.error_description}` : code,
      retryAfterMs: resp.status === 429 ? Number(resp.headers.get('retry-after') ?? 1) * 1000 : undefined,
    });
  }
  return json;
}

export function oauthClient({ site, clientId, clientSecret } = {}) {
  const base = String(site ?? 'https://ferrovyn.com').replace(/\/$/, '');
  const auth = clientSecret ? { client_secret: clientSecret } : {};
  return {
    exchangeCode(code, { redirectUri, verifier } = {}) {
      return form(`${base}/api/oauth2/token`, {
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        ...auth,
      });
    },
    refresh(refreshToken, { scope } = {}) {
      return form(`${base}/api/oauth2/token`, {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        scope,
        ...auth,
      });
    },
    revoke(token) {
      return form(`${base}/api/oauth2/revoke`, { token, client_id: clientId, ...auth });
    },
    async me(accessToken) {
      const resp = await fetch(`${base}/api/oauth2/@me`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new FerrovynError({ kind: resp.status === 401 ? 'auth' : 'server', message: json.error ?? `Server returned ${resp.status}` });
      return json;
    },
    async servers(accessToken) {
      const resp = await fetch(`${base}/api/oauth2/@me/servers`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new FerrovynError({ kind: resp.status === 401 ? 'auth' : 'server', message: json.error ?? `Server returned ${resp.status}` });
      return json;
    },
  };
}

function eventKey(publicKeyHex) {
  const raw = Buffer.from(publicKeyHex, 'hex');
  if (raw.length !== 32) throw new FerrovynError({ kind: 'invalid_argument', message: 'Event public key must be 32 bytes of hex' });
  return createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
    format: 'der',
    type: 'spki',
  });
}

export function verifySignature(publicKeyHex, timestamp, signatureHex, body, now = Date.now()) {
  const ts = String(timestamp ?? '');
  const sig = Buffer.from(String(signatureHex ?? ''), 'hex');
  const payload = Buffer.concat([Buffer.from(ts), Buffer.from('.'), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  const ok = sig.length === 64 && verify(null, payload, eventKey(publicKeyHex), sig);
  if (!ok) throw new FerrovynError({ kind: 'auth', message: 'Event signature is invalid' });
  if (Math.abs(now - Number(ts)) > EVENT_TOLERANCE_MS) {
    throw new FerrovynError({ kind: 'auth', message: 'Event timestamp is outside the allowed window' });
  }
  return true;
}

export function parseEvent(body) {
  const raw = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body));
  return raw;
}

export function verifyEvent(publicKeyHex, headers, body, now = Date.now()) {
  const get = (name) => headers[name] ?? headers[name.toLowerCase()] ?? headers.get?.(name);
  verifySignature(publicKeyHex, get('X-Ferrovyn-Timestamp'), get('X-Ferrovyn-Signature'), body, now);
  return parseEvent(body);
}

export async function postWebhook(url, message) {
  const content = String(message?.content ?? message?.text ?? '');
  if (content.length < 1 || content.length > 2000) {
    throw new FerrovynError({ kind: 'invalid_argument', message: 'Webhook content must be 1-2000 characters' });
  }
  const payload = { content };
  if (message.username) payload.username = message.username;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new FerrovynError({
      kind: resp.status === 429 ? 'rate_limited' : 'server',
      message: json.error ?? json.message ?? `Webhook returned ${resp.status}`,
      retryAfterMs: resp.status === 429 ? Number(resp.headers.get('retry-after') ?? 1) * 1000 : undefined,
    });
  }
  return json;
}
