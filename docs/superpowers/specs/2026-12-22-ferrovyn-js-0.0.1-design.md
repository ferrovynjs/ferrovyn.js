# ferrovyn.js 0.0.1 design

Date: 2026-12-22

## Intent and why

ferrovyn.js is the JavaScript library for writing Ferrovyn bots. Someone should be able to create `bot.js` or `bot.ts`, log a bot in, register slash commands, read encrypted channel messages, and reply.

Today that job is done with the Rust bot crate and with Ferrovyn-SDK language bindings (Python, .NET, C++). The SDK docs already name Ferrovyn-JavaScript as a separate project. The public `ferrovynjs/ferrovyn.js` repo is still only a README. The website at ferrovyn.js.org already describes this library as bots that hold their own keys.

The first release is version **0.0.1**. It is a working bot library, not a scaffold.

## Goals

- A Node bot can log in with a token and a key file, stay connected, and handle slash commands and encrypted messages.
- The library is JavaScript, usable from `bot.js` and from `bot.ts` (ESM plus type definitions).
- Crypto and the gateway match Ferrovyn protocol 3 and the v1 envelope rules in `Ferrovyn/ferrovyn-web` (`docs/sdk/protocol.md`, `docs/sdk/test-vectors/v1.json`, `crates/crypto`, `crates/sdk-core`).
- Secrets stay out of logs, errors, events, and `toString` / inspect output.
- A starter example can do the same job as the Rust `my-bot` starter for ping / roll / poll and a simple text reply.
- Running a bot needs no extra grants. Ferrovyn has no Discord-style privileged intents. `Client` takes no `intents` option. Login is the token and key file. After the bot has connected once, the owner adds it in **Server settings → Bots** by username. That path does not open an OAuth permission screen. The bot then uses the permissions the server already gives members (`@everyone` on a new server already includes view channel, send messages, read history, and embeds). 0.0.1 does not ask the developer to tick permissions, enable message content, or approve extra access.

## Non-goals for 0.0.1

- File upload and download
- Moderation helpers (kick, ban, timeout, roles, channel management)
- OAuth, app events, and incoming webhooks
- Rich Presence
- Voice
- Browser bots
- Publishing to npm (the package is built and versioned; publish waits for an explicit go-ahead)
- Matching discord.js names, intents, guild caches, or message buttons
- OAuth bot-invite links (`scope=bot&permissions=…`), which show a permission picker. The 0.0.1 add path is Server settings → Bots.

## Anti-goals

- A Discord bot library, or a thin rename of discord.js
- A native `.dll` / `.so` wrapper, or a WASM build of the Rust core
- Reading conversations the bot was not added to
- Logging or returning the bot token, key file contents, or `http_token`
- Requiring intents, privileged gateway flags, or a permission checklist before a bot can read and reply in channels it can already see

## Constraints

- Source of truth for the live API is private repo `Ferrovyn/ferrovyn-web` on `main` (currently app 0.2.65, protocol 3). Local `ferrovyn-web` checkouts may be behind.
- Bots talk to `wss://api.ferrovyn.com/ws` (or a configured URL). Frames are JSON text with a `"t"` field.
- Bot login is `bot_auth` with token, Ed25519 / X25519 public keys, key binding signature, and a signature over the challenge for `bot#<id>`. There is no intents field on the handshake.
- Adding a bot by username (`AddBot`) makes it a member. It receives `@everyone` permissions unless the server owner later changes roles. 0.0.1 library code does not request extra permissions.
- Key file format is the same as the Rust SDK: `{ "version": 1, "sign_sk": "<base64>", "dh_sk": "<base64>" }`. First run creates the file and never overwrites an existing one. Pins live next to it as `<name>.pins.json` (trust on first use).
- Messages are end-to-end encrypted. The bot seals for members who can view the channel and whose keys are trusted. Mentions may travel in the clear; message text does not.
- Bot send rate: bursts of 5, then 1 per second. The library waits for room by default.
- Node.js 18 or newer. Same floor as `@ferrovyn/rpc`.
- `ferrovyn-web` is private. Test vectors and protocol docs are copied or fetched into this repo for tests; they are not assumed to be public.

## Approaches considered

1. **Pure JavaScript library (chosen).** ferrovyn.js implements the gateway, key handling, and v1 encryption in JavaScript. Install is `npm` with no native binary. This is what was asked for, and what the SDK docs reserved for Ferrovyn-JavaScript. Cost: the crypto has to match the Rust core exactly, including test vectors.

2. **JavaScript wrapper around the native Ferrovyn-SDK.** Same path as Python / .NET / C++. Faster to ship and crypto stays one implementation. Rejected because the release is meant to be a JavaScript library, and native binaries per platform change how people install and run bots.

3. **Compile the Rust core to WebAssembly.** One crypto implementation, runs in Node. Rejected because it is still not a JavaScript implementation, and WASM packaging is extra machinery for a bot process.

## What 0.0.1 includes

### Runtime and package

Builder call: npm package name `ferrovyn.js`, version `0.0.1`, ESM, Node `>=18`, `index.js` plus `index.d.ts`, MIT. TypeScript users import the same package.

Default gateway: `wss://api.ferrovyn.com/ws`.

Environment defaults for examples: `FERROVYN_BOT_TOKEN` (also accept `FERROVYN_TOKEN`), `FERROVYN_BOT_KEYS` (default `bot-keys.json`), `FERROVYN_URL`.

### Public API

Follow the Ferrovyn-SDK surface, in JavaScript style, so docs can carry across languages.

- `Client.connect({ token, keysPath, url?, pinsPath?, reconnect?, heartbeat?, waitOnRateLimit?, receiveOwnMessages? })` — no `intents`
- `client.me`, `client.close()`, `client.nextEvent()`, and `client.on(event, handler)`
- Events for 0.0.1: `ready`, `message`, `command`, `serverAdded`, `securityAlert`, `serverError`, `disconnected`, `stopped`, plus `raw` for unknown frames
- `client.setCommands([...])`
- `client.send(channelId, text | outgoing)`, `client.reply(message, ...)`, `client.respond(command, ...)`
- Outgoing messages: text and embeds (title, description, color, fields, footer, url). File attachments are out of 0.0.1.
- `Command` / option kinds: string, integer, boolean, user
- Command argument helpers: `argStr`, `argInt`, `argBool`
- `client.trustUserKey(userId)` after a security alert
- `client.fetchHistory(channelId, before?)` so a bot can catch up after reconnect (the gateway does not replay missed messages)
- `client.sendRaw(protocolJson)` as the escape hatch
- One error type with `kind`, `code`, `message`, `retryAfterMs`

A small `Bot` helper may sit on `Client`: `bot.on("command", ...)`, `bot.command(name, description, handler)`, `bot.login()`. That is Ferrovyn event style, not a Discord clone.

Ids that can exceed JavaScript's safe integer range are strings in the public API. Builder call: the gateway uses i64 snowflakes; 0.0.1 exposes them as decimal strings.

### Gateway behaviour

- Connect, read `challenge`, refuse a protocol other than 3
- Load or create identity keys, send `bot_auth`, wait for `auth_ok`
- Keep `http_token` internal (needed later for files; never emitted)
- Cache servers, channels, members, roles, and DMs from `auth_ok` and later frames, enough to know who can view a channel
- Heartbeat: ping every 25s; treat the socket as dead if nothing arrives for 60s
- Reconnect with backoff from 1s doubling to 30s, with jitter. Stop for good on bad token, key mismatch, suspension, or protocol mismatch
- After reconnect, emit `ready` with `resumed: true`. Missed messages are not replayed
- Client-side bot rate limit matching the server
- Permission math matching the server / SDK, used to choose envelope recipients. Missing send permission fails the call instead of sending

### Encryption (v1 envelopes)

Implement the layout in `docs/sdk/protocol.md` and `crates/crypto`:

- Identity: Ed25519 + X25519, key binding domain `ferrite-keybind-v1`
- Auth signature domain `ferrite-auth-v1`
- Content: XChaCha20-Poly1305, domain `ferrite-content-v1`
- Key wrap: X25519 + HKDF-SHA256 + XChaCha20-Poly1305, domain `ferrite-wrap-v1`
- Envelope transcript signed with Ed25519, domain `ferrite-envelope-v1`
- Context `msg:<channel_id>`
- Verify sender signature and pinned keys before accepting plaintext
- Skip and report members whose keys changed or are invalid

Node does not ship XChaCha20-Poly1305. Builder call: use a well-known JS crypto library for XChaCha20-Poly1305, X25519, Ed25519, and HKDF (`@noble/curves`, `@noble/ciphers`, `@noble/hashes`, or equivalent), and prove it with the official test vectors.

### MLS

`main` contains MLS (`crates/crypto/src/mls.rs`, `FERROVYN_MLS`). The lab doc says production stays on existing encryption unless that flag is set. One-to-one DMs stay on v1.

Builder call for 0.0.1: implement v1 envelopes. If `auth_ok.mls_enabled` is true, or a message arrives as an MLS envelope, fail with a clear error that names MLS. Do not pretend to decrypt it. Full MLS is a later 0.0.x if production turns it on.

### Tests

- Unit tests for config, key file create/reload, token redaction, backoff, rate limit, permission bits
- Crypto tests against `docs/sdk/test-vectors/v1.json` (auth signatures, envelopes that must open, envelopes that must fail)
- Gateway tests against a local Ferrovyn server when one is available: login, `ready`, added to a server, command, encrypted reply a person can read
- If no local server is present, those integration tests skip with the reason

### Example and README

- `examples/ping-bot.js` (and the same in TypeScript if it stays small)
- README: create a bot, set the token, run the example, add the bot in Server settings → Bots, keep the key file. No intents to enable and no permission checklist.

## What's left to the builder

- Exact file layout under `src/`
- Which Noble (or equivalent) package versions to pin
- How channel permission calculation is structured, as long as recipients match the server
- Whether `Bot` is a separate export or methods on `Client`, as long as both `bot.js` and `bot.ts` can write a working bot
- Test runner (`node:test` is enough)

## Later releases (not 0.0.1)

- Encrypted files
- Edit, delete, react, typing
- Moderation and channel helpers
- OAuth, webhooks, app event signature checks
- MLS when production requires it
- npm publish and public API docs on the ferrovyn.js site
