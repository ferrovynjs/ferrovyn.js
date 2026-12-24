import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { authorizeUrl, createPkce, verifyEvent } from '../index.js';
import { FileKey, chunkCount } from '../src/files.js';

describe('apps and files', () => {
  test('PKCE matches the RFC 7636 vector', () => {
    const pkce = createPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    assert.equal(pkce.challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  test('authorize URL carries PKCE and scopes', () => {
    const pkce = createPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    const url = authorizeUrl('https://ferrovyn.com/', {
      clientId: 'a_1',
      redirectUri: 'http://127.0.0.1:8080/cb',
      scopes: ['identify', 'email'],
      state: 's t',
      codeChallenge: pkce.challenge,
    });
    assert.match(url, /^https:\/\/ferrovyn.com\/oauth2\/authorize\?/);
    assert.match(url, /code_challenge_method=S256/);
    assert.match(url, /scope=identify%20email/);
    assert.match(url, /state=s%20t/);
  });

  test('event signatures verify', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const hex = spki.subarray(spki.length - 32).toString('hex');
    const body = Buffer.from('{"id":"1","type":"ping"}');
    const ts = String(Date.now());
    const sig = sign(null, Buffer.concat([Buffer.from(ts), Buffer.from('.'), body]), privateKey).toString('hex');
    const event = verifyEvent(hex, { 'X-Ferrovyn-Timestamp': ts, 'X-Ferrovyn-Signature': sig }, body);
    assert.equal(event.type, 'ping');
  });

  test('file chunks round-trip and reject a swapped last flag', () => {
    const key = FileKey.generate();
    const plain = Buffer.from('hello file');
    const ct = key.encryptChunk(0, true, plain);
    assert.equal(key.decryptChunk(0, true, ct).toString(), 'hello file');
    assert.throws(() => key.decryptChunk(0, false, ct));
    assert.equal(chunkCount(0), 1);
  });
});
