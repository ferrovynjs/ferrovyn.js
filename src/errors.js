export class FerrovynError extends Error {
  constructor({ kind, code = 0, message, retryAfterMs } = {}) {
    super(message);
    this.name = 'FerrovynError';
    this.kind = kind;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }

  toJSON() {
    const out = { kind: this.kind, code: this.code, message: this.message };
    if (this.retryAfterMs != null) out.retryAfterMs = this.retryAfterMs;
    return out;
  }
}

const CODES = {
  RATE_LIMITED: 10003,
  BAD_REQUEST: 10001,
  TOO_LARGE: 10002,
  CODE_LIMIT: 20025,
  LOCKED_OUT: 20004,
  BAD_LOGIN: 20003,
  BAD_KEYS: 20040,
  NO_ACCESS: 30001,
  NOT_FOUND: 40001,
  INVALID_INPUT: 40003,
  NOT_FOUND_ROUTE: 10404,
  BOT_PRIVATE: 40004,
};

export function classify(message) {
  const m = String(message).toLowerCase().replace('\u2019', "'");
  const has = (...words) => words.some((w) => m.includes(w));
  if (has('too quickly', 'too many', 'slow down')) return CODES.RATE_LIMITED;
  if (has('invalid bot token', 'login or password')) return CODES.BAD_LOGIN;
  if (has("keys don't match", 'signature invalid', 'sender mismatch')) return CODES.BAD_KEYS;
  if (has('too large', 'too big')) return CODES.TOO_LARGE;
  if (has('bots ')) return 30004;
  return 10000;
}

export function kindFromCode(code) {
  if (code === CODES.RATE_LIMITED || code === CODES.CODE_LIMIT || code === CODES.LOCKED_OUT) return 'rate_limited';
  if (code === CODES.BAD_REQUEST || code === CODES.INVALID_INPUT || code === CODES.TOO_LARGE) return 'invalid_argument';
  if (code === CODES.NOT_FOUND || code === CODES.NOT_FOUND_ROUTE) return 'not_found';
  if (code === CODES.BAD_KEYS) return 'auth';
  if (code >= 20000 && code <= 29999) return 'auth';
  if ((code >= 30000 && code <= 39999) || code === CODES.BOT_PRIVATE) return 'forbidden';
  return 'server';
}

export function errorFromServer(message, code = 0, retryAfterMs) {
  const resolved = code === 0 ? classify(message) : code;
  const kind = kindFromCode(resolved);
  return new FerrovynError({
    kind,
    code: resolved,
    message,
    retryAfterMs: retryAfterMs ?? (kind === 'rate_limited' ? 1000 : undefined),
  });
}

export function errorFromLogin(message, redactor) {
  const text = redactor ? redactor.text(message) : message;
  const m = text.toLowerCase();
  if (m.startsWith("couldn't reach") || m.includes('timed out') || m.includes('did not respond') || m.includes('connection closed')) {
    return new FerrovynError({ kind: 'network', message: text });
  }
  if (m.startsWith('server speaks protocol') || m.startsWith('unexpected handshake') || m.startsWith('bad server message')) {
    return new FerrovynError({ kind: 'protocol', message: text });
  }
  if (m.startsWith('suspended:')) {
    return new FerrovynError({ kind: 'auth', code: CODES.NO_ACCESS, message: 'This bot account is suspended' });
  }
  if (m.includes("keys don't match") || m.includes('invalid identity keys') || m.includes('signature invalid')) {
    return new FerrovynError({ kind: 'auth', code: CODES.BAD_KEYS, message: text });
  }
  if (m.includes("doesn't look like a bot token") || m.includes('invalid bot token')) {
    return new FerrovynError({ kind: 'auth', code: CODES.BAD_LOGIN, message: text });
  }
  const err = errorFromServer(text, 0);
  if (err.code === 10000) return new FerrovynError({ kind: 'network', message: text });
  return err;
}

export function isPermanent(err) {
  return ['auth', 'protocol', 'invalid_argument', 'closed'].includes(err.kind);
}
