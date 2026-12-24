import { spawnSync } from 'node:child_process';
import { createReadStream, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { decode } from '../src/decode.js';

const SECOND = 48000 * 2 * 2;
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

async function read(decoder) {
  const chunks = [];
  for await (const chunk of decoder) chunks.push(chunk);
  return Buffer.concat(chunks);
}

test('a missing FFmpeg is explained', async () => {
  await assert.rejects(read(decode('song.mp3', { ffmpegPath: 'no-such-ffmpeg' })), /FFmpeg.*install/i);
});

test('refuses input it does not know', () => {
  for (const input of [undefined, null, 5, '', {}]) assert.throws(() => decode(input), TypeError);
  assert.throws(() => decode(new URL('ftp://example.com/a.mp3')), TypeError);
});

describe('with FFmpeg', { skip: !hasFfmpeg, concurrency: true }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ferrovyn-voice-')), 'tone.wav');
  if (hasFfmpeg) spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', file]);

  test('reads a path, a file URL, bytes and a stream', async () => {
    for (const input of [file, pathToFileURL(file), readFileSync(file), createReadStream(file)]) {
      const pcm = await read(decode(input));
      assert.equal(pcm.length, SECOND);
      assert.ok(pcm.some((byte) => byte !== 0));
    }
  });

  test('reads a web address', async () => {
    const server = createServer((req, res) => res.end(readFileSync(file)));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      assert.equal((await read(decode(`http://127.0.0.1:${server.address().port}/tone.wav`))).length, SECOND);
    } finally {
      server.close();
    }
  });

  test('a web playlist cannot make it read local files', async () => {
    const list = `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${pathToFileURL(file)}\n#EXT-X-ENDLIST\n`;
    const server = createServer((req, res) => res.end(list));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const pcm = await read(decode(`http://127.0.0.1:${server.address().port}/list.m3u8`)).catch(() => Buffer.alloc(0));
      assert.equal(pcm.length, 0);
    } finally {
      server.close();
    }
  });

  test('text that looks like an FFmpeg option or protocol is only ever a file name', async () => {
    for (const input of ['-version', `concat:${file}`, 'lavfi:sine']) {
      await assert.rejects(read(decode(input)), /No such file|Invalid argument|FFmpeg/);
    }
  });

  test('a file that is not audio fails with a reason', async () => {
    await assert.rejects(read(decode(Buffer.from('this is not a song'))), /FFmpeg/);
  });

  test('a stream that breaks fails with its own error', async () => {
    const broken = new Readable({ read() { this.destroy(new Error('download broke')); } });
    await assert.rejects(read(decode(broken)), /download broke/);
  });

  test('a stream that breaks while it waits its turn does not crash the bot', async () => {
    const waiting = new Readable({ read() {} });
    const decoder = decode(waiting);
    waiting.destroy(new Error('download broke'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await assert.rejects(read(decoder), /download broke/);
  });

  test('kill ends it without an error, before or while it is read', async () => {
    const unread = decode(file);
    unread.kill();
    assert.equal((await read(unread)).length, 0);
    const endless = decode(new Readable({ read() {} }));
    const reading = read(endless);
    setTimeout(() => endless.kill(), 100);
    await reading;
  });
});
