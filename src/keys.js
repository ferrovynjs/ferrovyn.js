import { chmodSync, mkdirSync, openSync, closeSync, readFileSync, writeSync, fsyncSync } from 'node:fs';
import { dirname } from 'node:path';
import { Identity } from './crypto.js';
import { FerrovynError } from './errors.js';

export function loadOrCreateIdentity(path) {
  try {
    const text = readFileSync(path, 'utf8');
    let file;
    try {
      file = JSON.parse(text);
    } catch {
      throw new FerrovynError({ kind: 'crypto', message: `${path} isn't a Ferrovyn key file` });
    }
    try {
      return Identity.fromFile(file);
    } catch {
      throw new FerrovynError({ kind: 'crypto', message: `${path} holds damaged keys` });
    }
  } catch (err) {
    if (err instanceof FerrovynError) throw err;
    if (err.code !== 'ENOENT') {
      throw new FerrovynError({ kind: 'invalid_argument', message: `Couldn't read ${path}: ${err.message}` });
    }
  }

  const identity = Identity.generate();
  const text = `${JSON.stringify(identity.toFile(), null, 2)}\n`;
  try {
    const dir = dirname(path);
    if (dir && dir !== '.') mkdirSync(dir, { recursive: true });
    const fd = openSync(path, 'wx', 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      chmodSync(path, 0o600);
    } catch {
      // Windows ignores POSIX modes.
    }
  } catch (err) {
    throw new FerrovynError({ kind: 'invalid_argument', message: `Couldn't save the bot's keys to ${path}: ${err.message}` });
  }
  return identity;
}
