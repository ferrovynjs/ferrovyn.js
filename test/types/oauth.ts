import * as bot from 'ferrovyn.js';
import { FerrovynError, authorizeUrl, createPkce, oauthClient, randomState, readCallback, type Account, type Tokens } from '@ferrovynjs/oauth';

const state = randomState();
const { verifier, challenge } = createPkce();
const link: string = authorizeUrl('https://ferrovyn.com', { clientId: 'a_1', redirectUri: 'https://example.com/cb', scopes: ['identify', 'servers'], state, codeChallenge: challenge });
const oauth = oauthClient({ clientId: 'a_1', clientSecret: 'fvs_1' });

try {
  const { code, serverId } = readCallback(new URL('https://example.com/cb'), state);
  // @ts-expect-error there is no code when only a bot was added
  await oauth.exchangeCode(code);
  if (code) {
    const tokens: Tokens = await oauth.exchangeCode(code, { verifier });
    const account: Account = await oauth.me(tokens.access_token);
    const names: string[] = (await oauth.servers(tokens.access_token)).map((server) => server.name);
    console.log(link, serverId, account.email ?? 'no email', names);
  }
} catch (err) {
  if (err instanceof FerrovynError && err.kind === 'rate_limited') console.log(err.retryAfterMs);
}

// @ts-expect-error not a scope
authorizeUrl('https://ferrovyn.com', { clientId: 'a_1', scopes: ['messages'] });
// @ts-expect-error clientId is missing
oauthClient({});

// ferrovyn.js exports the same things.
const same: typeof oauth = bot.oauthClient({ clientId: 'a_1' });
const error: FerrovynError = new bot.FerrovynError();
console.log(same, error, bot.readCallback, bot.createPkce, bot.randomState, bot.authorizeUrl);
