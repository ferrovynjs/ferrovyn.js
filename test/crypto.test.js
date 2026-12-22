import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Identity,
  authMessage,
  verifyAuth,
  verifyPublicIdentity,
} from '../src/crypto.js';

const vectors = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../docs/sdk/test-vectors/v1.json'), 'utf8'),
);

function identityNamed(name) {
  const row = vectors.identities.find((i) => i.name === name);
  assert.ok(row, `missing identity ${name}`);
  return Identity.fromFile({ version: 1, sign_sk: row.sign_sk, dh_sk: row.dh_sk });
}

describe('v1 crypto vectors', () => {
  test('auth signatures match the official byte layout and signatures', () => {
    for (const row of vectors.auth) {
      const id = identityNamed(row.identity);
      const msg = authMessage(row.nonce, row.username);
      assert.equal(Buffer.from(msg).toString('hex'), row.message_hex);
      assert.equal(id.signAuth(row.nonce, row.username), row.sig);
      assert.equal(verifyAuth(id.signPkB64(), row.nonce, row.username, row.sig), true);
    }
  });

  test('published identities verify their key binding and fingerprint', () => {
    for (const row of vectors.identities) {
      const pub = verifyPublicIdentity(row.sign_pk, row.dh_pk, row.key_sig);
      assert.equal(pub.fingerprint, row.fingerprint);
    }
    const bad = vectors.public_identity.find((p) => p.valid === false);
    assert.throws(() => verifyPublicIdentity(bad.sign_pk, bad.dh_pk, bad.key_sig));
  });

  test('official envelopes open for listed recipients and fail for everyone else', () => {
    for (const row of vectors.envelopes) {
      const sender = vectors.identities.find((i) => i.name === row.sender);
      for (const name of row.opens_for) {
        const me = vectors.identities.find((i) => i.name === name);
        const opened = identityNamed(name).open(
          me.user_id,
          row.context,
          row.envelope,
          Buffer.from(sender.sign_pk, 'base64'),
        );
        assert.equal(Buffer.from(opened).toString('utf8'), row.plaintext_utf8);
      }
      for (const name of row.not_for) {
        const me = vectors.identities.find((i) => i.name === name);
        assert.throws(() =>
          identityNamed(name).open(
            me.user_id,
            row.context,
            row.envelope,
            Buffer.from(sender.sign_pk, 'base64'),
          ),
        );
      }
    }
  });

  test('tampered envelopes from the must-fail list do not open', () => {
    for (const row of vectors.must_fail) {
      const sender = vectors.identities.find((i) => i.name === row.sender);
      const me = vectors.identities.find((i) => i.name === row.open_as);
      assert.throws(() =>
        identityNamed(row.open_as).open(
          me.user_id,
          row.context,
          row.envelope,
          Buffer.from(sender.sign_pk, 'base64'),
        ),
      );
    }
  });

  test('a newly sealed envelope opens for each recipient and rejects the wrong context', () => {
    const alice = identityNamed('alice');
    const bob = identityNamed('bob');
    const carol = identityNamed('carol');
    const env = alice.seal(1001, 'msg:7', Buffer.from('hello bob'), [
      [1001, alice.dhPk()],
      [1002, bob.dhPk()],
    ]);
    assert.equal(Buffer.from(bob.open(1002, 'msg:7', env, alice.signPk())).toString(), 'hello bob');
    assert.throws(() => carol.open(1003, 'msg:7', env, alice.signPk()));
    assert.throws(() => bob.open(1002, 'msg:8', env, alice.signPk()));
  });
});
