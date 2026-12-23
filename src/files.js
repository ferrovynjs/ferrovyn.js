import { randomBytes } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { FerrovynError } from './errors.js';

export const FILE_CHUNK_SIZE = 8 * 1024 * 1024;
const FILE_DOMAIN = Buffer.from('ferrite-file-v1\0');

export function chunkCount(size) {
  return Math.max(1, Math.ceil(Number(size) / FILE_CHUNK_SIZE));
}

export function guessMime(name) {
  const ext = String(name).split('.').pop()?.toLowerCase() ?? '';
  return ({
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    pdf: 'application/pdf',
    zip: 'application/zip',
    txt: 'text/plain',
    log: 'text/plain',
    md: 'text/plain',
    json: 'application/json',
  })[ext] ?? 'application/octet-stream';
}

function nonce(prefix, index) {
  const out = Buffer.alloc(24);
  prefix.copy(out, 0);
  out.writeBigUInt64BE(BigInt(index), 16);
  return out;
}

function aad(index, last) {
  const out = Buffer.alloc(FILE_DOMAIN.length + 5);
  FILE_DOMAIN.copy(out, 0);
  out.writeUInt32BE(index, FILE_DOMAIN.length);
  out[FILE_DOMAIN.length + 4] = last ? 1 : 0;
  return out;
}

export class FileKey {
  constructor(key, prefix) {
    this.key = Buffer.from(key);
    this.prefix = Buffer.from(prefix);
  }

  static generate() {
    return new FileKey(randomBytes(32), randomBytes(16));
  }

  static fromB64(key, prefix) {
    const k = Buffer.from(key, 'base64');
    const p = Buffer.from(prefix, 'base64');
    if (k.length !== 32) throw new FerrovynError({ kind: 'crypto', message: 'file key: wrong length' });
    if (p.length !== 16) throw new FerrovynError({ kind: 'crypto', message: 'file nonce: wrong length' });
    return new FileKey(k, p);
  }

  keyB64() {
    return this.key.toString('base64');
  }

  prefixB64() {
    return this.prefix.toString('base64');
  }

  encryptChunk(index, last, plaintext) {
    return Buffer.from(xchacha20poly1305(this.key, nonce(this.prefix, index), aad(index, last)).encrypt(plaintext));
  }

  decryptChunk(index, last, ciphertext) {
    try {
      return Buffer.from(xchacha20poly1305(this.key, nonce(this.prefix, index), aad(index, last)).decrypt(ciphertext));
    } catch {
      throw new FerrovynError({ kind: 'crypto', message: 'file chunk failed to decrypt (corrupted or tampered)' });
    }
  }
}

async function apiError(resp) {
  const text = await resp.text().catch(() => '');
  return text.trim() || `Server returned ${resp.status}`;
}

export async function uploadBytes({ base, token, channelId, name, mime, bytes }) {
  const size = bytes.length;
  const chunks = chunkCount(size);
  const created = await fetch(`${base}/api/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel_id: channelId, size, chunks }),
  });
  if (!created.ok) throw new FerrovynError({ kind: 'server', message: await apiError(created) });
  const { file_id: fileId } = await created.json();
  const key = FileKey.generate();
  try {
    for (let n = 0; n < chunks; n += 1) {
      const start = n * FILE_CHUNK_SIZE;
      const plain = bytes.subarray(start, Math.min(size, start + FILE_CHUNK_SIZE));
      const ct = key.encryptChunk(n, n + 1 === chunks, plain);
      let attempt = 0;
      for (;;) {
        const put = await fetch(`${base}/api/files/${fileId}/chunks/${n}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
          body: ct,
        });
        if (put.ok) break;
        if (put.status < 500 || attempt >= 3) throw new FerrovynError({ kind: 'server', message: await apiError(put) });
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      }
    }
    const done = await fetch(`${base}/api/files/${fileId}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!done.ok) throw new FerrovynError({ kind: 'server', message: await apiError(done) });
  } catch (err) {
    await fetch(`${base}/api/files/${fileId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    throw err;
  }
  return {
    id: fileId,
    name,
    mime,
    size,
    key: key.keyB64(),
    nonce: key.prefixB64(),
    chunks,
  };
}

export async function downloadBytes({ base, token, file }) {
  if (file.id == null) throw new FerrovynError({ kind: 'invalid_argument', message: 'This file has no download' });
  const key = FileKey.fromB64(file.key, file.nonce);
  if (file.chunks !== chunkCount(file.size)) {
    throw new FerrovynError({ kind: 'invalid_argument', message: 'File metadata is inconsistent' });
  }
  const parts = [];
  let got = 0;
  for (let n = 0; n < file.chunks; n += 1) {
    const resp = await fetch(`${base}/api/files/${file.id}/chunks/${n}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) throw new FerrovynError({ kind: 'server', message: await apiError(resp) });
    const ct = Buffer.from(await resp.arrayBuffer());
    const pt = key.decryptChunk(n, n + 1 === file.chunks, ct);
    parts.push(pt);
    got += pt.length;
  }
  if (got !== file.size) throw new FerrovynError({ kind: 'crypto', message: 'Downloaded file has the wrong size' });
  return Buffer.concat(parts);
}
