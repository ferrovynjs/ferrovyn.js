import { createServer } from 'node:http';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { FerrovynError, authorizeUrl, createPkce, oauthClient, randomState, readCallback } from '../index.js';

const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

describe('login link', () => {
  test('PKCE matches the RFC 7636 vector', () => {
    assert.deepEqual(createPkce(VERIFIER), { verifier: VERIFIER, challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', method: 'S256' });
  });

  test('random values are new each time and well formed', () => {
    assert.notEqual(createPkce().verifier, createPkce().verifier);
    assert.match(createPkce().verifier, /^[\w-]{43}$/);
    assert.notEqual(randomState(), randomState());
    assert.match(randomState(), /^[\w-]{22}$/);
  });

  test('refuses a weak verifier', () => {
    assert.throws(() => createPkce('short'), { name: 'FerrovynError', kind: 'invalid_argument' });
  });

  test('carries everything the login page needs', () => {
    const url = new URL(authorizeUrl('https://ferrovyn.com/', {
      clientId: 'a_1', redirectUri: 'https://example.com/cb?a=1&b=2', scopes: ['identify', 'email'], state: 's t', codeChallenge: 'c',
    }));
    assert.equal(url.origin + url.pathname, 'https://ferrovyn.com/oauth2/authorize');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      client_id: 'a_1', response_type: 'code', redirect_uri: 'https://example.com/cb?a=1&b=2', scope: 'identify email', state: 's t', code_challenge: 'c', code_challenge_method: 'S256',
    });
  });

  test('a link that only adds a bot asks for no code', () => {
    const url = new URL(authorizeUrl('https://ferrovyn.com', { clientId: 'a_1', scopes: ['bot'], permissions: 0 }));
    assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: 'a_1', scope: 'bot', permissions: '0' });
  });
});

describe('coming back from the login page', () => {
  test('gives the code, from a full address, a path or a URL', () => {
    for (const url of ['https://example.com/cb?code=fvc_1&state=abc', '/cb?code=fvc_1&state=abc', new URL('https://example.com/cb?code=fvc_1&state=abc')]) {
      assert.deepEqual(readCallback(url, 'abc'), { code: 'fvc_1', serverId: null });
    }
  });

  test('gives the server a bot was added to', () => {
    assert.deepEqual(readCallback('/cb?server_id=5&state=abc', 'abc'), { code: null, serverId: '5' });
  });

  test('refuses a login that this person did not start', () => {
    for (const [url, state] of [['/cb?code=x&state=other', 'abc'], ['/cb?code=x', 'abc'], ['/cb?code=x&state=', ''], ['/cb?code=x', undefined], ['/cb?code=x&state=undefined', undefined], ['/cb?error=access_denied', 'abc']]) {
      assert.throws(() => readCallback(url, state), { kind: 'auth' }, `${url} ${state}`);
    }
  });

  test('says when the person cancelled, or the link was wrong', () => {
    assert.throws(() => readCallback('/cb?error=access_denied&error_description=The+user+cancelled&state=abc', 'abc'), { kind: 'forbidden', message: 'access_denied: The user cancelled' });
    assert.throws(() => readCallback('/cb?error=invalid_scope&state=abc', 'abc'), { kind: 'invalid_argument' });
    assert.throws(() => readCallback('/cb?state=abc', 'abc'), { kind: 'invalid_argument' });
  });
});

describe('tokens and accounts', () => {
  const requests = [];
  let answer;
  let site;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], form: Object.fromEntries(new URLSearchParams(body)) });
    const [status, content, headers = {}] = answer;
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(typeof content === 'string' ? content : JSON.stringify(content));
  });
  before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    site = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  async function call(use, reply = [200, {}], options = { clientSecret: 'fvs_1' }) {
    answer = reply;
    const result = await use(oauthClient({ site: `${site}/`, clientId: 'a_1', ...options }));
    return { result, request: requests.at(-1) };
  }

  test('exchanges a code', async () => {
    const tokens = { access_token: 'fva_1', refresh_token: 'fvr_1', expires_in: 3600 };
    const { result, request } = await call((o) => o.exchangeCode('fvc_1', { redirectUri: 'https://example.com/cb', verifier: VERIFIER }), [200, tokens]);
    assert.deepEqual(result, tokens);
    assert.equal(`${request.method} ${request.url}`, 'POST /api/oauth2/token');
    assert.match(request.type, /^application\/x-www-form-urlencoded/);
    assert.deepEqual(request.form, { grant_type: 'authorization_code', code: 'fvc_1', client_id: 'a_1', client_secret: 'fvs_1', redirect_uri: 'https://example.com/cb', code_verifier: VERIFIER });
  });

  test('an app without a secret sends none', async () => {
    const { request } = await call((o) => o.exchangeCode('fvc_1', { verifier: VERIFIER }), [200, {}], {});
    assert.deepEqual(request.form, { grant_type: 'authorization_code', code: 'fvc_1', client_id: 'a_1', code_verifier: VERIFIER });
  });

  test('refreshes and revokes', async () => {
    const { request } = await call((o) => o.refresh('fvr_1', { scope: 'identify' }));
    assert.deepEqual(request.form, { grant_type: 'refresh_token', refresh_token: 'fvr_1', scope: 'identify', client_id: 'a_1', client_secret: 'fvs_1' });
    const revoked = await call((o) => o.revoke('fva_1'));
    assert.equal(revoked.request.url, '/api/oauth2/revoke');
    assert.deepEqual(revoked.request.form, { token: 'fva_1', client_id: 'a_1', client_secret: 'fvs_1' });
  });

  test('reads the account and its servers', async () => {
    const me = await call((o) => o.me('fva_1'), [200, { id: '1' }]);
    assert.deepEqual([me.result, me.request.method, me.request.url, me.request.auth], [{ id: '1' }, 'GET', '/api/oauth2/@me', 'Bearer fva_1']);
    const servers = await call((o) => o.servers('fva_1'), [200, [{ id: '5' }]]);
    assert.deepEqual([servers.result, servers.request.url], [[{ id: '5' }], '/api/oauth2/@me/servers']);
  });

  test('says what went wrong, without the secret or a token', async () => {
    const cases = [
      [(o) => o.exchangeCode('fvc_1'), 400, 'invalid_grant', 'auth'],
      [(o) => o.refresh('fvr_1'), 401, 'invalid_client', 'auth'],
      [(o) => o.refresh('fvr_1'), 400, 'invalid_scope', 'invalid_argument'],
      [(o) => o.me('fva_1'), 401, 'invalid_token', 'auth'],
      [(o) => o.servers('fva_1'), 403, 'insufficient_scope', 'forbidden'],
      [(o) => o.me('fva_1'), 503, 'temporarily_unavailable', 'server'],
    ];
    for (const [use, status, error, kind] of cases) {
      await assert.rejects(call(use, [status, { error, error_description: 'Why' }]), (err) => {
        assert.ok(err instanceof FerrovynError);
        assert.deepEqual([err.kind, err.message], [kind, `${error}: Why`]);
        assert.doesNotMatch(JSON.stringify(err) + err.stack, /fv[a-z]_1/);
        return true;
      });
    }
  });

  test('says how long to wait', async () => {
    const limited = (headers) => call((o) => o.me('fva_1'), [429, { error: 'slow_down' }, headers]);
    await assert.rejects(limited({ 'Retry-After': '7' }), { kind: 'rate_limited', retryAfterMs: 7000 });
    await assert.rejects(limited({}), { kind: 'rate_limited', retryAfterMs: 1000 });
    await assert.rejects(limited({ 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }), { kind: 'rate_limited', retryAfterMs: 1000 });
  });

  test('an answer that is not from Ferrovyn is an error', async () => {
    await assert.rejects(call((o) => o.me('fva_1'), [502, '<html>Bad gateway</html>']), { kind: 'server', message: 'Ferrovyn answered with status 502' });
    await assert.rejects(call((o) => o.me('fva_1'), [200, '<html>Hello</html>']), { kind: 'server' });
  });

  test('a server that cannot be reached is a network error', async () => {
    await assert.rejects(oauthClient({ site: 'http://127.0.0.1:1', clientId: 'a_1' }).me('fva_1'), { kind: 'network' });
  });

  test('needs a client id', () => {
    assert.throws(() => oauthClient({}), { kind: 'invalid_argument' });
    assert.throws(() => authorizeUrl('https://ferrovyn.com', {}), { kind: 'invalid_argument' });
  });
});
