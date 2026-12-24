import { spawn } from 'node:child_process';
import { pipeline, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

// FFmpeg closes its input early when it has read enough, or is stopped.
const CLOSED_EARLY = new Set(['EPIPE', 'EOF', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED']);
const ERROR_TEXT_MAX = 2000;

// Files, web addresses and piped audio each get only the FFmpeg protocols they need,
// so a playlist from the web can't open files on this computer.
const file = (path) => ({ args: ['-protocol_whitelist', 'file,crypto', '-i', `file:${path}`] });
const web = (href) => ({
  args: ['-protocol_whitelist', 'http,https,tcp,tls,crypto', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', href],
});
const pipe = (stream) => ({ args: ['-protocol_whitelist', 'pipe', '-i', 'pipe:0'], stream });

function source(input) {
  if (input instanceof URL) {
    if (input.protocol === 'file:') return file(fileURLToPath(input));
    if (/^https?:$/.test(input.protocol)) return web(input.href);
  } else if (typeof input === 'string' && input) {
    return /^https?:\/\//i.test(input) ? web(input) : file(input);
  } else if (input instanceof Uint8Array) {
    return pipe(() => Readable.from([input]));
  } else if (input instanceof Readable) {
    return pipe(() => input);
  }
  throw new TypeError('Play a file path, an http or https address, bytes or a readable stream');
}

/** Turns audio into 48 kHz 16-bit stereo with FFmpeg, which starts when it is first read. */
export function decode(input, { ffmpegPath = 'ffmpeg' } = {}) {
  const { args, stream } = source(input);
  let ffmpeg = null;
  let killed = false;
  let inputError = null;
  // A stream can break while it waits its turn in the queue.
  if (input instanceof Readable) input.once('error', (err) => { inputError = err; });

  async function* read() {
    if (killed) return;
    if (inputError) throw inputError;
    ffmpeg = spawn(ffmpegPath, ['-v', 'error', ...args, '-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let said = '';
    ffmpeg.stderr.on('data', (text) => { said = (said + text).slice(-ERROR_TEXT_MAX); });
    const over = new Promise((resolve) => {
      ffmpeg.once('error', (error) => resolve({ error }));
      ffmpeg.once('close', (code) => resolve({ code }));
    });
    ffmpeg.stdin.on('error', () => {});
    if (stream) {
      pipeline(stream(), ffmpeg.stdin, (err) => {
        if (err && !CLOSED_EARLY.has(err.code)) inputError ??= err;
      });
    } else {
      ffmpeg.stdin.end();
    }
    let readError = null;
    try {
      yield* ffmpeg.stdout;
    } catch (err) {
      readError = err;
    }
    const { error, code } = await over;
    if (killed) return;
    if (error) {
      throw new Error(error.code === 'ENOENT'
        ? `FFmpeg was not found at "${ffmpegPath}". Install it from https://ffmpeg.org`
        : `FFmpeg could not start: ${error.message}`);
    }
    if (inputError ?? readError) throw inputError ?? readError;
    if (code !== 0) throw new Error(`FFmpeg could not play this: ${said.trim() || `it stopped with code ${code}`}`);
  }

  return {
    [Symbol.asyncIterator]: read,
    kill() {
      killed = true;
      ffmpeg?.kill();
      if (input instanceof Readable) input.destroy();
    },
  };
}
