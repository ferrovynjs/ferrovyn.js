# @ferrovynjs/oauth

Add "Log in with Ferrovyn" to a website or app. It needs no bot, and has no dependencies.

```bash
npm install @ferrovynjs/oauth
```

## Set up

In the Ferrovyn Developer Portal, open your application. Copy its Application ID and client secret, and register the address people come back to, such as `https://example.com/callback`. For testing, `http://localhost:3000/callback` works too.

Keep the client secret on your server. It must never be in a web page.

## A small website

```js
import { createServer } from 'node:http';
import { authorizeUrl, createPkce, oauthClient, randomState, readCallback } from '@ferrovynjs/oauth';

const site = 'https://ferrovyn.com';
const clientId = process.env.FERROVYN_CLIENT_ID;
const redirectUri = 'http://localhost:3000/callback';
const oauth = oauthClient({ site, clientId, clientSecret: process.env.FERROVYN_CLIENT_SECRET });

createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/login') {
    const state = randomState();
    const { verifier, challenge } = createPkce();
    // Add "Secure" to the cookie when your site uses https.
    res.setHeader('Set-Cookie', `login=${state}.${verifier}; HttpOnly; SameSite=Lax; Max-Age=600; Path=/callback`);
    res.writeHead(302, { Location: authorizeUrl(site, { clientId, redirectUri, scopes: ['identify'], state, codeChallenge: challenge }) });
    res.end();
  } else if (path === '/callback') {
    try {
      const [state, verifier] = (/(?:^|; )login=([^;]*)/.exec(req.headers.cookie)?.[1] ?? '').split('.');
      const { code } = readCallback(req.url, state);
      const tokens = await oauth.exchangeCode(code, { redirectUri, verifier });
      const account = await oauth.me(tokens.access_token);
      res.end(`Hello ${account.display_name}!`);
    } catch (err) {
      console.error(err.message);
      res.writeHead(400).end('Could not log you in.');
    }
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end('<a href="/login">Log in with Ferrovyn</a>');
  }
}).listen(3000);
```

Always give `readCallback` the `state` you saved for this person. Without that check, someone could be logged in to another person's account.

Use `account.id` to recognize people. Names can change.

## Scopes

- `identify`: who they are, with `oauth.me(token)`.
- `email`: adds `email` and `email_verified` to that. Check `email_verified` before you trust the address.
- `servers`: the servers they are in, with `oauth.servers(token)`.
- `bot`: adds your application's bot to a server they pick. `permissions` in `authorizeUrl` says what it asks for, and `serverId` from `readCallback` says where it went.

No scope gives access to messages.

## Tokens

An access token works for 1 hour, and a refresh token for 30 days.

- `oauth.refresh(refreshToken)` gives a new pair. Save both: the old ones stop working, and using an old refresh token again ends the login everywhere.
- `oauth.revoke(token)` ends a token, for example when someone logs out.

Store tokens like passwords.

## Desktop and mobile apps

These can't keep a secret. Mark the application as a public client in the Developer Portal, leave out `clientSecret`, and always use `createPkce()`.

## Errors

Failed calls throw a `FerrovynError` with a `kind`:

- `auth`: the code, token, secret or `state` is wrong or no longer works. Let them log in again.
- `forbidden`: they cancelled, or the token lacks a scope.
- `rate_limited`: wait `retryAfterMs`.
- `invalid_argument`, `network` or `server`: anything else.
