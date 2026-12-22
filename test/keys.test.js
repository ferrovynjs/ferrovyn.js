import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOrCreateIdentity } from '../src/keys.js';

describe('key files', () => {
  test('creates a version 1 key file on first run and reloads the same keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ferrovyn-keys-'));
    const path = join(dir, 'bot-keys.json');
    const first = loadOrCreateIdentity(path);
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(typeof saved.sign_sk, 'string');
    assert.equal(typeof saved.dh_sk, 'string');
    const second = loadOrCreateIdentity(path);
    assert.equal(second.signPkB64(), first.signPkB64());
    assert.equal(second.dhPkB64(), first.dhPkB64());
  });

  test('never overwrites an existing key file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ferrovyn-keys-'));
    const path = join(dir, 'bot-keys.json');
    const first = loadOrCreateIdentity(path);
    writeFileSync(path, JSON.stringify(first.toFile(), null, 2));
    const before = readFileSync(path, 'utf8');
    loadOrCreateIdentity(path);
    assert.equal(readFileSync(path, 'utf8'), before);
  });
});
