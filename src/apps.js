import { verify, createPublicKey } from 'node:crypto';
import { FerrovynError } from './errors.js';

export const EVENT_TOLERANCE_MS = 5 * 60 * 1000;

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
