/** What the person is asked for. `bot` adds your bot to a server they pick. */
export type Scope = 'identify' | 'email' | 'servers' | 'bot';

export class FerrovynError extends Error {
  /** For example `auth`, `forbidden`, `invalid_argument`, `rate_limited`, `network` or `server`. */
  kind: string;
  code: number;
  /** How long to wait, when `kind` is `rate_limited`. */
  retryAfterMs?: number;
}

export interface AuthorizeRequest {
  /** The Application ID: `a_...`. */
  clientId: string;
  /** Has to be registered for the application. */
  redirectUri?: string;
  scopes?: Scope[];
  /** From `randomState()`. */
  state?: string;
  /** `challenge` from `createPkce()`. */
  codeChallenge?: string;
  /** Permissions for the bot, with the `bot` scope. */
  permissions?: number;
}

export interface Tokens {
  access_token: string;
  token_type: string;
  /** Seconds until `access_token` stops working. */
  expires_in: number;
  /** Works once: every refresh gives a new one. */
  refresh_token: string;
  /** Separated by spaces. */
  scope: string;
}

export interface Account {
  id: string;
  public_id: string;
  username: string;
  handle: string;
  display_name: string;
  avatar: string | null;
  bot: boolean;
  created: number;
  scopes: Scope[];
  /** Only with the `email` scope. */
  email?: string | null;
  /** Only with the `email` scope. */
  email_verified?: boolean;
}

export interface AccountServer {
  id: string;
  public_id: string;
  name: string;
  has_icon: boolean;
  /** True when this person owns the server. */
  owner: boolean;
  /** This person's permissions there, as a decimal number. */
  permissions: string;
}

export interface OAuthClient {
  exchangeCode(code: string, options?: { redirectUri?: string; verifier?: string }): Promise<Tokens>;
  /** Gives new tokens. The old ones stop working. */
  refresh(refreshToken: string, options?: { scope?: string }): Promise<Tokens>;
  revoke(token: string): Promise<Record<string, never>>;
  /** Who logged in. Needs the `identify` scope. */
  me(accessToken: string): Promise<Account>;
  /** Their servers. Needs the `servers` scope. */
  servers(accessToken: string): Promise<AccountServer[]>;
}

/** A random value that ties a login to the person who started it. */
export function randomState(): string;
export function createPkce(verifier?: string): { verifier: string; challenge: string; method: 'S256' };
/** The address of the page where someone allows the login. `site` is `https://ferrovyn.com`. */
export function authorizeUrl(site: string, request: AuthorizeRequest): string;
/**
 * Reads the address someone comes back to. Throws when `state` is not the one saved when they left,
 * when they cancelled, or when the link was wrong.
 */
export function readCallback(url: string | URL, state: string | undefined): {
  /** For `exchangeCode`. Null when the link only added a bot. */
  code: string | null;
  /** The server a bot was added to, or null. */
  serverId: string | null;
};
/** Leave out `clientSecret` for an app that can't keep one; it then has to use PKCE. */
export function oauthClient(options: { site?: string; clientId: string; clientSecret?: string }): OAuthClient;
