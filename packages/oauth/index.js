import { createHash, randomBytes } from 'node:crypto';

const SITE = 'https://ferrovyn.com';
const TIMEOUT_MS = 15_000;
const KINDS = {
  invalid_client: 'auth',
  invalid_grant: 'auth',
  invalid_token: 'auth',
  insufficient_scope: 'forbidden',
  access_denied: 'forbidden',
  invalid_request: 'invalid_argument',
  invalid_scope: 'invalid_argument',
  unsupported_grant_type: 'invalid_argument',
  unsupported_response_type: 'invalid_argument',
};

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

const fail = (kind, message, retryAfterMs) => new FerrovynError({ kind, message, retryAfterMs });
const explain = (error, description) => (description ? `${error}: ${description}` : error);
const trimSite = (site) => String(site).replace(/\/+$/, '');

/** A random value that ties a login to the person who started it. */
export function randomState() {
  return randomBytes(16).toString('base64url');
}

export function createPkce(verifier = randomBytes(32).toString('base64url')) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    throw fail('invalid_argument', 'A PKCE verifier is 43-128 characters of A-Z a-z 0-9 - . _ ~');
  }
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url'), method: 'S256' };
}

/** The address of the page where someone allows the login. */
export function authorizeUrl(site, { clientId, redirectUri, scopes = [], state, codeChallenge, permissions } = {}) {
  if (!clientId) throw fail('invalid_argument', 'clientId is missing');
  const query = [['client_id', clientId]];
  if (scopes.some((scope) => scope !== 'bot')) query.push(['response_type', 'code']);
  if (redirectUri) query.push(['redirect_uri', redirectUri]);
  if (scopes.length) query.push(['scope', scopes.join(' ')]);
  if (state) query.push(['state', state]);
  if (codeChallenge) query.push(['code_challenge', codeChallenge], ['code_challenge_method', 'S256']);
  if (permissions != null) query.push(['permissions', permissions]);
  return `${trimSite(site)}/oauth2/authorize?${query.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
}

/** Reads the address someone comes back to. `state` is the one saved when they left. */
export function readCallback(url, state) {
  const query = new URL(url, 'http://localhost').searchParams;
  // Without this check, someone could be logged in to another person's account.
  if (!state || query.get('state') !== state) throw fail('auth', 'This login was not started here: the state does not match');
  const error = query.get('error');
  if (error) throw fail(KINDS[error] ?? 'server', explain(error, query.get('error_description')));
  const code = query.get('code');
  const serverId = query.get('server_id');
  if (!code && !serverId) throw fail('invalid_argument', 'This address has no code');
  return { code, serverId };
}

async function request(url, options) {
  let response;
  let text;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await response.text();
  } catch (err) {
    throw fail('network', `Could not reach Ferrovyn: ${err.cause?.message || err.message}`);
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not from Ferrovyn itself, for example a proxy's error page.
  }
  if (response.ok && json) return json;
  const message = json?.error ? explain(json.error, json.error_description) : `Ferrovyn answered with status ${response.status}`;
  if (response.status === 429) throw fail('rate_limited', message, (Number(response.headers.get('retry-after')) || 1) * 1000);
  throw fail(KINDS[json?.error] ?? 'server', message);
}

/** Leave out `clientSecret` for an app that can't keep one; it then has to use PKCE. */
export function oauthClient({ site = SITE, clientId, clientSecret } = {}) {
  if (!clientId) throw fail('invalid_argument', 'clientId is missing');
  const api = `${trimSite(site)}/api/oauth2`;

  function post(path, fields) {
    const all = { ...fields, client_id: clientId, client_secret: clientSecret };
    const body = new URLSearchParams(Object.entries(all).filter(([, value]) => value != null && value !== ''));
    return request(`${api}/${path}`, { method: 'POST', body });
  }
  const get = (path, accessToken) => request(`${api}/${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });

  return {
    exchangeCode: (code, { redirectUri, verifier } = {}) => post('token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
    refresh: (refreshToken, { scope } = {}) => post('token', { grant_type: 'refresh_token', refresh_token: refreshToken, scope }),
    revoke: (token) => post('revoke', { token }),
    me: (accessToken) => get('@me', accessToken),
    servers: (accessToken) => get('@me/servers', accessToken),
  };
}
