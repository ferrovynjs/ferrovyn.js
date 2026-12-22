import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { channelPermissions } from '../src/perms.js';

const vectors = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../docs/sdk/test-vectors/v1.json'), 'utf8'),
);

describe('channel permissions', () => {
  test('matches every official permission vector', () => {
    const { owner_id, everyone, roles, cases } = vectors.permissions;
    for (const row of cases) {
      const bits = channelPermissions(
        { ownerId: owner_id, everyone, roles },
        row.user_id,
        row.member_roles,
        row.overrides,
      );
      assert.equal(bits, row.expected, row.description);
    }
  });
});
