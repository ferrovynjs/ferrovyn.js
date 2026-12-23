import { FerrovynError } from './errors.js';

export const DEFAULT_URL = 'wss://api.ferrovyn.com/ws';

function defaultPinsPath(keysPath) {
  return String(keysPath).replace(/\.[^.\\/]+$/, '') + '.pins.json';
}

function isLocalAddress(addr) {
  const hostport = addr.split('/')[0];
  if (hostport.startsWith('[')) return true;
  const idx = hostport.lastIndexOf(':');
  const host = (idx === -1 ? hostport : hostport.slice(0, idx)).toLowerCase();
  const port = idx === -1 ? null : hostport.slice(idx + 1);
  if (port) return true;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost') || !host.includes('.')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export function normalizeUrl(input) {
  let url = String(input ?? '').trim();
  if (!url) throw new FerrovynError({ kind: 'invalid_argument', message: 'Enter a server address' });
  if (url.startsWith('http://')) url = `ws://${url.slice(7)}`;
  else if (url.startsWith('https://')) url = `wss://${url.slice(8)}`;
  else if (!url.startsWith('ws://') && !url.startsWith('wss://')) {
    url = `${isLocalAddress(url) ? 'ws' : 'wss'}://${url}`;
  }
  const after = url.split('://')[1] ?? '';
  if (!after.includes('/')) url += '/ws';
  return url;
}

export function httpBase(wsUrl) {
  const url = new URL(wsUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url.origin;
}

export function parseConfig(input = {}) {
  if (Object.prototype.hasOwnProperty.call(input, 'intents')) {
    throw new FerrovynError({ kind: 'invalid_argument', message: 'Ferrovyn bots do not use intents' });
  }
  if (Object.prototype.hasOwnProperty.call(input, 'presence')) {
    throw new FerrovynError({ kind: 'invalid_argument', message: 'Ferrovyn bots do not use presence' });
  }
  const token = String(input.token ?? '').trim();
  const keysPath = input.keysPath ?? input.keys_path ?? process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json';
  const parts = token.split('.');
  if (parts.length < 2 || !/^\d+$/.test(parts[0]) || !parts.slice(1).join('.')) {
    throw new FerrovynError({
      kind: 'invalid_argument',
      message: "That doesn't look like a bot token (expected <bot id>.<secret>)",
    });
  }
  if (!keysPath) throw new FerrovynError({ kind: 'invalid_argument', message: 'keysPath is required' });

  const reconnectIn = input.reconnect === false
    ? { enabled: false }
    : (input.reconnect && typeof input.reconnect === 'object' ? input.reconnect : {});
  const heartbeatIn = input.heartbeat && typeof input.heartbeat === 'object' ? input.heartbeat : {};
  const reconnect = {
    enabled: reconnectIn.enabled !== false,
    initialDelayMs: reconnectIn.initialDelayMs ?? reconnectIn.initial_delay_ms ?? 1000,
    maxDelayMs: reconnectIn.maxDelayMs ?? reconnectIn.max_delay_ms ?? 30000,
    maxAttempts: reconnectIn.maxAttempts ?? reconnectIn.max_attempts ?? 0,
  };
  const heartbeat = {
    intervalMs: heartbeatIn.intervalMs ?? heartbeatIn.interval_ms ?? 25000,
    timeoutMs: heartbeatIn.timeoutMs ?? heartbeatIn.timeout_ms ?? 60000,
  };
  if (heartbeat.intervalMs < 1000 || heartbeat.timeoutMs <= heartbeat.intervalMs) {
    throw new FerrovynError({
      kind: 'invalid_argument',
      message: 'heartbeat: intervalMs must be at least 1000 and timeoutMs longer than it',
    });
  }
  if (reconnect.initialDelayMs <= 0 || reconnect.maxDelayMs < reconnect.initialDelayMs) {
    throw new FerrovynError({
      kind: 'invalid_argument',
      message: 'reconnect: initialDelayMs must be above 0 and maxDelayMs at least as long',
    });
  }

  const cfg = {
    url: normalizeUrl(input.url ?? DEFAULT_URL),
    token,
    keysPath,
    pinsPath: input.pinsPath ?? input.pins_path ?? defaultPinsPath(keysPath),
    reconnect,
    heartbeat,
    waitOnRateLimit: input.waitOnRateLimit ?? input.wait_on_rate_limit ?? true,
    receiveOwnMessages: input.receiveOwnMessages ?? input.receive_own_messages ?? false,
  };

  Object.defineProperty(cfg, Symbol.for('nodejs.util.inspect.custom'), {
    value() {
      return {
        url: cfg.url,
        token: '[redacted]',
        keysPath: cfg.keysPath,
        pinsPath: cfg.pinsPath,
        reconnect: cfg.reconnect,
        heartbeat: cfg.heartbeat,
        waitOnRateLimit: cfg.waitOnRateLimit,
        receiveOwnMessages: cfg.receiveOwnMessages,
      };
    },
  });
  cfg.toString = () => `Config { url: ${cfg.url}, token: [redacted], keysPath: ${cfg.keysPath} }`;
  cfg.toJSON = () => ({
    url: cfg.url,
    token: '[redacted]',
    keysPath: cfg.keysPath,
    pinsPath: cfg.pinsPath,
  });
  return cfg;
}
