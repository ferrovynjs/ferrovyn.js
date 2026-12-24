# The gateway and bot authentication (protocol v3, as of 0.2.16)

This page describes what the server speaks **today**. The source of truth is
`crates/proto` (types), `crates/server/src/lib.rs` + `bots.rs` (server side)
and `crates/client-core/src/conn.rs` (client side). Proposed changes are
listed in [tracker.md](tracker.md), not here.

## Transport

- One WebSocket per session: `wss://<host>/ws`. The hosted gateway is
  `wss://api.ferrovyn.com/ws`. Clients append `?categories=1` to say they
  understand channel categories, and `activity_kinds=1` to say they can read
  Streaming and Custom activities. Apps that omit `activity_kinds=1` are not
  sent those kinds, including in the activity list on sign-in.
- Every frame is a JSON **text** frame. Both directions are internally tagged
  with `"t"` in `snake_case`, e.g. `{"t":"ping"}`.
- A frame can be up to 16 MiB (`MAX_WS_MESSAGE`). A message envelope can be up
  to 1 MiB (`MAX_ENVELOPE`).
- **Keepalive:**
  - Clients send WebSocket pings, and Ferrovyn-SDK also sends `{"t":"ping"}`. The
    server replies `{"t":"pong"}`.
  - Ferrovyn-SDK sends a ping every 25 s. If nothing at all arrives for 60 s, it
    treats the socket as dead and reconnects.
  - The server gives a socket 120 s to finish logging in.
- Unknown fields must be ignored by both sides. Unknown `t` values in server
  frames should be skipped (Ferrovyn-SDK passes them through as `raw` events).

## Handshake

```
client                                   server
  │ ── WebSocket connect ───────────────▶ │
  │ ◀── {"t":"challenge","nonce","server_name","protocol":3,"signup":{…}}
  │ ── {"t":"bot_auth", token, sign_pk, dh_pk, key_sig, sig} ─▶
  │ ◀── {"t":"auth_ok", me, servers, dms, relationships, http_token, …}
  │       or {"t":"error","message","code"} / {"t":"suspended",…}
```

1. **Challenge.**
   - `nonce` is base64 of 32 random bytes.
   - If `protocol` isn't 3, the client stops with a protocol error. Ferrovyn-SDK
     reports `ErrorKind::Protocol` and doesn't retry.
2. **`bot_auth`.**
   - `token`: the bot token, `"<bot user id>.<secret>"`. It's shown once to the
     owner (Settings → Developer). The server stores only an Argon2id hash.
   - `sign_pk`, `dh_pk`: the bot's Ed25519 and X25519 public keys (base64).
   - `key_sig`: Ed25519 signature over
     `"ferrite-keybind-v1\0" ‖ dh_pk(32 bytes)`, which binds the two keys.
   - `sig`: Ed25519 signature over the auth message:
     `"ferrite-auth-v1\0" ‖ u64le(len(nonce)) ‖ nonce ‖ u64le(len(name)) ‖ lowercase(name)`.
     `nonce` is the base64 text as sent, and `name` is `"bot#<bot user id>"`.
     The test vectors include `message_hex` for checking the byte layout.
3. **The server checks:**
   - The token hash. If it fails: "Invalid bot token", code 20003.
   - The signature. If it fails: "Bot signature invalid".
   - On the **first** login, it verifies `key_sig` and registers the keys.
   - On later logins, the keys must equal the registered ones. Otherwise the
     owner has to reset them in Settings → Developer, and the next login
     registers new ones.
4. **`auth_ok`** carries the bot's `UserInfo`, the servers it's in (members,
   roles, channels, overrides), DMs, and `http_token`, the bearer token for the
   file API. `http_token` is a secret: Ferrovyn-SDK keeps it internal and strips it
   from anything it passes on.

People log in differently: password → key backup → `auth`. That flow is in
`conn.rs` and isn't part of the bot SDKs.

## What bots may do

`bots::bot_may` refuses these with "Bots can't do that" (code 30004):

- friend requests
- creating or joining servers, invites
- profile, tag and badge changes
- billing and boosts
- managing bots and applications
- activity privacy
- reports and staff actions

Everything else follows normal permissions, including voice. Only bots may send
`set_commands`. A bot may send `set_activity` with Playing, Streaming,
Listening, Watching, Custom, or Competing. Rich Presence does not need to
be turned on for that. `set_activity_privacy` stays refused.

A bot joins a server only when a member with **Manage Server** adds it
(`add_bot`). The bot must have connected once first, so its keys exist. A
private bot can only be added by its owner. Servers have a bot cap that
boosting raises.

## Messages and end-to-end encryption

- **Sending:**
  `{"t":"send_message","channel_id","envelope",{"attachments":[file ids]}}`.
- **Receiving:** `{"t":"message","message":{id, channel_id, sender_id, created, edited, envelope, reactions}}`.
- **Other message frames:** `edit_message`, `delete_message`, `react`,
  `typing`, and `fetch_history {channel_id, before}`, which is answered by
  `history`.

An **envelope** is `{v:1, sender, eph_pk, nonce, ct, keys:[{recipient, nonce, key}], sig, mentions?}`.
Binary fields are base64. How it's built:

- One random 256-bit content key encrypts the plaintext with
  XChaCha20-Poly1305. The AAD is
  `"ferrite-content-v1\0" ‖ u64le(len(context)) ‖ context ‖ i64le(sender)`.
- The content key is wrapped for each recipient with
  XChaCha20-Poly1305 under `HKDF-SHA256(salt = eph_pk, ikm = X25519(eph, recipient_dh), info = "ferrite-wrap-v1\0" ‖ recipient_dh ‖ i64le(recipient))`.
  The AAD of each wrap is the content nonce.
- The sender signs a SHA-256 transcript of everything except `mentions`, with
  Ed25519.

The authoritative layout is in `crates/crypto/src/lib.rs`. Check any new
implementation against [test-vectors/v1.json](test-vectors/v1.json).

**Contexts** bind an envelope to where it belongs, so it can't be replayed
elsewhere:

- `msg:<channel_id>` for channel and DM messages
- `sig:<from>:<to>` for call signaling

**Call signals** are `{"t":"signal","to","envelope"}`, and arrive as
`{"t":"signal","from","envelope"}`. The envelope is sealed only for the other
person. Its plaintext is `{ts, data}`, where `data` is
`{kind:"key", id, key}` (index 0 to 255, base64 of 32 bytes) or
`{kind:"key_request"}`. A `ts` more than two minutes off is refused.

**Plaintext** of a message is JSON `MessageBody`:

```
{text, ts, files?, reply?, embeds?, command?, preview_added?}
```

A command invocation is `command: {bot, name, args}`. Clients only accept one
from a person, never from another bot.

**Who gets a wrapped key:**

- The sender seals for every member whose channel permissions include
  **View Channel**. Permissions come from the server's roles and the channel's
  overrides (`PermContext::channel`).
- The member's keys must also be trusted: pinned on first sight (TOFU), and
  unchanged since.
- Members with changed or invalid keys are skipped and reported back in the
  `SendReceipt`.
- A bot is a recipient only where it is a member and can view the channel.

**Mentions** (`envelope.mentions`) are in the clear so the server can count
unreads and send pushes. They aren't signed. Text never is in the clear.

## Files

Attachments are encrypted on the client and uploaded over HTTP with
`Authorization: Bearer <http_token>`. The endpoints:

- `POST /api/files`
- `PUT /api/files/:id/chunks/:n` (8 MiB plaintext chunks)
- `POST /api/files/:id/complete`
- `GET /api/files/:id/link`

The file's key and nonce travel inside the message's encrypted `files` entry.
Ferrovyn-SDK doesn't put them in events: download through `download_attachment`.

## Errors

`{"t":"error","message","code"}`. `code` comes from `ferrovyn_proto::errors`.
Older servers send 0, and the SDK then classifies the text the same way the
server does. Code ranges:

| Range | Meaning | Ferrovyn-SDK kind |
|---|---|---|
| 10000–10999 | general (10003 rate limited, 10002 too large) | `rate_limited` / `invalid_argument` / `server` |
| 20000–29999 | login and account (20003 bad login, 20040 bad keys) | `auth` |
| 30000–39999 | access (30001 no access, 30004 bots can't) | `forbidden` |
| 40001 / 40003 | not found / invalid input | `not_found` / `invalid_argument` |
| 50000–59999 | Plus, tiers, billing | `server` |

**Request ids.** A client may put an optional `rid` (1 to 64 letters, digits,
`-` or `_`) on any request. An error caused by that request repeats the `rid`,
and a rate-limited error also carries `retry_after_ms`. A request that succeeds
is answered with `{"t":"ack","rid"}`, plus `message_id` for a send. Without a
`rid`, an error arrives as an event and can't be matched to the call.

ferrovyn.js puts a `rid` on sends, edits, deletes, reactions, and voice calls.
Leaving voice is answered only by the `ack`. `voice_left` means the server
removed the bot.

`{"t":"suspended", until, reason, …}` instead of `auth_ok`, or live, means the
account is suspended. Ferrovyn-SDK stops with `auth`.

## Rate limits

These are server-side (`App::rate_check`):

- **People:** bursts of 10, refilled at 2 per second.
- **Bots:** bursts of 5, refilled at 1 per second. With Redis this is counted
  across instances in 5-second windows.
- **What counts:** sending and editing messages, reactions, reports, and some
  profile changes.
- **Over the limit:** "You're sending messages too quickly. Slow down a
  little.", code 10003.

Ferrovyn-SDK mirrors the bot bucket. By default it waits for room
(`wait_on_rate_limit`) instead of sending into a refusal.

## Reconnecting

After a drop the client logs in again from the challenge and gets a fresh
`auth_ok`. It may then send `{"t":"resume","since":<unix ms>}`. The server
replays messages created after `since` in the channels the account can read,
then sends `{"t":"resumed","truncated":false}`. `truncated` is true when more
messages were missed than the server replays: use `fetch_history` for the rest.
Ferrovyn-SDK's backoff:

- starts at 1 s, doubles each attempt, and caps at 30 s
- multiplied by a random 50–100% (jitter)
- stops for good on auth errors, protocol mismatch or suspension
