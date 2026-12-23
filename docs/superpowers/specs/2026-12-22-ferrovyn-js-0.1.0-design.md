# ferrovyn.js 0.1.0 and bot activity design

Date: 2026-12-22

## Intent and why

ferrovyn.js 0.0.2 can log a bot in, stay connected, read encrypted messages, register slash commands, and reply. Bot authors asked for the next library to read like discord.js, while still talking to the current Ferrovyn gateway.

They also asked bots to show the same kinds of activity Discord bots can show: Playing, Streaming, Listening, Watching, Custom, and Competing. The Ferrovyn server on `staging` refuses activity from bots, and it has no Streaming or Custom activity type. A library method alone cannot make "Playing Ferrovyn" appear.

This release is version **0.1.0**. It replaces the 0.0.2 JavaScript names. It adds edit, delete, react, and typing. It adds bot activity, which requires a Ferrovyn server change first.

Work lands on two branches, both named `dev/api`:

- `ferrovynjs/ferrovyn.js` `dev/api`, from `main` at `690d8c0`
- `Ferrovyn/ferrovyn-web` `dev/api`, from `staging` at `dc8d656`

## Goals

- A bot author can write a client in the discord.js shape: `new Client({ keysPath })`, `client.login(token)`, `messageCreate`, `message.reply()`, `message.edit()`, `message.delete()`, `message.react()`, and `interactionCreate` with `interaction.reply()`.
- Communities stay **servers**. Message text stays **`message.text`**.
- The bot still holds its own encryption keys. Login still needs the key file and the token.
- The bot can edit its own messages, delete messages it is allowed to delete, add and remove reactions, and show typing. It hears when someone else does those things.
- A bot can set its online status and one activity. A signed-in person can see any bot's activity by opening that bot's profile.
- Activity types match Discord's bot types: Playing, Streaming, Listening, Watching, Custom, and Competing.
- Secrets stay out of logs, errors, events, and `toString` / inspect output.
- The README and the ping example use the 0.1.0 API.

## Non-goals for 0.1.0

- Encrypted file upload and download
- Moderation and channel helpers
- OAuth, incoming webhooks, and app-event signature checks
- MLS
- Public API docs on the ferrovyn.js site
- Gateway intents, including `GatewayIntentBits`
- CommonJS `require`
- Renaming servers to guilds, or `message.text` to `message.content`
- Keeping the 0.0.2 names as aliases
- Rich Presence images, party size, join secrets, and activity buttons
- Voice, browser bots, and matching every discord.js class

## Anti-goals

- A second package, or a second Ferrovyn protocol
- A bot API that pretends intents or presence options do something
- Showing a bot activity only to friends, which bots do not have
- Letting a game or desktop app set a free activity name. That rule stays for people.
- Logging or returning the bot token, key file contents, or `http_token`

## Constraints

- The live bot protocol remains Ferrovyn protocol 3 on the current gateway. Ids stay decimal strings.
- The server source of truth for this work is `Ferrovyn/ferrovyn-web` branch `dev/api`.
- Bots may edit only their own messages. A bot may delete someone else's message in a server when it has Manage Messages. Adding a reaction needs Add Reactions. Typing needs Send Messages.
- Ferrovyn errors are not correlated with the call that caused them. The library checks permission and rate limit before sending.
- Bot send rate stays bursts of 5, then 1 per second. Edit and react count toward that limit. The library waits for room by default.
- Current Rich Presence rules, which this design changes only for bots:
  - `bot_may` refuses `set_activity` and `set_activity_privacy`
  - activity sharing defaults off
  - the audience is the user's contacts
  - the server replaces `activity.name` with the application name
  - kinds are only Playing, Listening, Watching, and Competing
  - the desktop and web UI label only those four kinds
- A bot can already send `set_status` with online, idle, dnd, or invisible.
- Node.js 18 or newer. The package stays ESM.
- `docs/` in ferrovyn.js is part of the repo. The published npm package still ships `index.js`, `index.d.ts`, `src`, `README.md`, and `LICENSE`.

## Approaches considered

1. **Replace the public API in the current package, and allow bot activity on the server (chosen).** One JavaScript surface, discord.js methods and events, Ferrovyn words for server and text. Bot activity becomes a real server feature, then a `client.user` method. Cost: 0.0.2 bots must be rewritten, and the server, protocol, and app UI change on `dev/api`.

2. **Keep the 0.0.2 API and add discord.js names beside it.** Existing bots keep running. Every action then has two names, and the request was one discord.js-shaped library.

3. **Ship the JavaScript activity method without changing the server.** The call would fail with "Bots can't do that", and even a successful set would stay hidden because sharing is off and bots have no contacts.

## Decisions already made

- The library keeps using the current Ferrovyn API. There is no new server protocol and no new package.
- The public JavaScript API changes in place. 0.1.0 removes `Bot.login`, `Client.connect`, `client.send`, `client.reply`, `client.respond`, and the `message` / `command` event payloads.
- `new Client()` takes `keysPath`. It takes no `intents` option.
- `intents` and `presence` passed to the constructor throw an error that says Ferrovyn bots do not use those options.
- Login is `await client.login(token)`. The token is not stored on a readable `client.token` property.
- `keysPath` may also come from `FERROVYN_BOT_KEYS`, default `bot-keys.json`. The token may come from `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN` when `login()` is called with no argument.
- Servers stay servers: `client.servers`, `message.server`, `serverCreate`.
- Message text stays `message.text`.
- The package stays ESM.

## Library API

Builder call: classes live under `src/` and are exported from `index.js` and `index.d.ts`. `Client` remains the connection. `Bot` is no longer exported.

```js
import { Client, ActivityType } from 'ferrovyn.js';

const client = new Client({ keysPath: 'bot-keys.json' });

client.once('ready', async () => {
  await client.application.commands.set([
    { name: 'ping', description: 'Check that the bot is alive' },
  ]);
  await client.user.setActivity('Ferrovyn', { type: ActivityType.Playing });
});

client.on('messageCreate', async (message) => {
  if (message.text === 'hello bot') {
    const sent = await message.reply('Hi');
    await sent.edit('Hi again');
    await message.react('👋');
    await message.channel.sendTyping();
  }
});

client.on('interactionCreate', async (interaction) => {
  if (interaction.commandName === 'ping') await interaction.reply('pong');
});

await client.login(process.env.FERROVYN_BOT_TOKEN);
```

### Client

- `new Client({ keysPath, url?, pinsPath?, reconnect?, heartbeat?, waitOnRateLimit?, receiveOwnMessages? })`
- `client.login(token?)` connects and resolves when the bot is ready
- `client.user` is the bot user after login, otherwise null
- `client.servers` is a cache of servers the bot is in, keyed by id
- `client.destroy()` closes the connection. This replaces `close()`
- `client.on` / `client.once` use the event names below
- `client.application.commands.set(commands)` registers slash commands over the open connection. If it is called before ready, the library sends the list when login finishes
- `client.sendRaw(protocolJson)` stays as the escape hatch
- `client.nextEvent()` stays for programs that pull events instead of using listeners
- `client.trustUserKey(userId)` stays, because Ferrovyn pins keys and discord.js has no equivalent

`Client` inspect and `toJSON` show the bot username and connection state. They do not show the token, keys, or `http_token`.

### Messages

A `Message` has `id`, `text`, `author`, `channel`, `server`, `embeds`, `attachments`, `createdTimestamp`, and `editedTimestamp`.

- `message.reply(text | outgoing)` sends a reply and resolves to the sent `Message`
- `message.edit(text | outgoing)` replaces the bot's own message body and resolves to the updated `Message`
- `message.delete()` deletes the message when the bot is allowed to
- `message.react(emoji)` adds the bot's reaction
- `message.reactions` lists the reactions on that message. Each reaction has `emoji` and `users.remove()`, which removes the bot's own reaction. This is the discord.js way to take a reaction back.
- `message.channel.send(text | outgoing)` sends in that channel
- `message.channel.sendTyping()` sends typing
- `channel.messages.fetch({ before? })` returns history

`send`, `reply`, and `edit` wait for the server to echo the stored message, then resolve to that `Message`. The echo of the bot's own message does not also emit `messageCreate` unless `receiveOwnMessages` is on. The resolved message includes `skipped`, the usernames whose keys were not trusted.

An edit sends a new encrypted envelope for the same message id. The new body replaces text and embeds. Attachments are unchanged in 0.1.0, because file send is a later release.

The library keeps messages it has decrypted, so `messageUpdate` can pass the previous message and `messageDelete` can pass the message when the bot saw it. Builder call: keep at most the latest 1000 decrypted messages, and drop a message when it is deleted. If the bot never decrypted the message, the event still carries `id` and `channelId`, and `text` is empty.

### Commands

Slash commands arrive as `interactionCreate`. The interaction has `commandName`, `options`, `user`, `channel`, `server`, and `reply()`.

- `interaction.options.getString(name)`, `getInteger(name)`, `getBoolean(name)`, and `getUser(name)`
- `interaction.reply(text | outgoing)` sends an encrypted channel message quoting the command, and resolves to that `Message`

Ferrovyn slash commands are encrypted channel messages. There is no interaction token and no three-second acknowledgement. 0.1.0 does not add `deferReply`.

Command definitions stay `{ name, description, options? }` with option kinds `string`, `integer`, `boolean`, and `user`. A bot can register up to 50 commands.

### Presence

- `client.user.setStatus('online' | 'idle' | 'dnd' | 'invisible')`
- `client.user.setActivity(name, { type?, url?, state? })`
- `client.user.setActivity(null)` clears the activity
- `ActivityType` values: `Playing`, `Streaming`, `Listening`, `Watching`, `Custom`, `Competing`
- Default type is `Playing`
- `Streaming` requires `url`, an `https://` link
- `Custom` shows `name` as the custom line. `state` is unused for Custom
- For the other types, `name` is the activity name and `state` is the optional second line

## Events

Each listener receives the objects directly, the way discord.js does.

- `ready` with the client
- `messageCreate` with the message
- `messageUpdate` with the old message and the new message
- `messageDelete` with the message
- `messageReactionAdd` with the reaction and the user
- `messageReactionRemove` with the reaction and the user
- `typingStart` with the channel and the user
- `interactionCreate` with the interaction
- `serverCreate` when the bot is added to a server
- `serverMemberAdd` and `serverMemberRemove`
- `warn` or the existing security alert when a person's key changes. Builder call: emit `securityAlert` with the same payload 0.0.2 used, so key changes stay visible
- `error` for server errors, with secrets removed
- `shardDisconnect` is not used. A dropped connection emits nothing new beyond the existing reconnect behavior, and `ready` fires again after reconnect. Builder call: emit `ready` again after reconnect, matching 0.0.2's resumed ready, and do not invent Discord shard events

Unknown gateway frames stay available through `client.nextEvent()` and a `raw` event.

## Server: bot activity

On `Ferrovyn/ferrovyn-web` `dev/api`:

- Add activity kinds `Streaming` and `Custom`
- Add optional `url` on `Activity`. Only Streaming may set it, and it must pass the existing https URL check
- Allow a bot to send `set_activity`. Keep refusing `set_activity_privacy` for bots
- A bot can set an activity as soon as the bot exists. The application does not need Rich Presence turned on. This matches Discord, where a bot sets its own presence without a Rich Presence switch
- A bot activity does not use the person's activity-sharing toggle. Bots cannot open that setting, and sharing defaults off
- For a bot, the server keeps the `name` the bot sent, after the same text cleaning used for other activity text. It does not replace that name with the application name. Game and desktop activities keep the current rule
- `app_id` on a bot activity is the bot's application id. The server fills it in. The bot does not choose another application's id
- A signed-in person can see every bot's current activity, and only on that bot's profile card. Member lists, the DM list, and the friends list do not show bot activity. The viewer does not need to share a server with the bot. The profile hides the activity when the bot is invisible, offline, or disconnected. Person activities keep the current rules.
- The activity clears when the bot disconnects, same as a person's activity clears when the connection that set it closes
- The desktop and web UI show Streaming as "Streaming {details or name}" and Custom as the custom text. Existing kinds keep their current labels
- Update `docs/rich-presence.md` and the protocol notes so they say bots may set an activity

Person accounts keep the current Rich Presence rules.

## Tests

ferrovyn.js:

- Constructor rejects `intents` and `presence`
- Login, key file, redaction, and encryption tests from 0.0.2 still pass against the new API
- Mock gateway tests cover `message.reply`, `edit`, `delete`, `react`, `reactions.users.remove()`, typing, command reply, and the new events
- `setActivity` sends the activity the server design describes
- Live server tests skip when no server is available

ferrovyn-web:

- A bot `set_activity` is accepted even when the application has Rich Presence turned off
- A person still cannot have their activity name replaced by a free name from a game client, unless the existing person path already allows that
- A signed-in person who does not share a server with the bot can still receive that bot's activity for the profile card
- A member list update does not include bot activity
- Streaming without a valid https URL is refused
- Custom and the four existing kinds round-trip
- Bot `set_activity_privacy` is still refused

## What's left to the builder

- File layout of the new classes under `src/`
- The exact cache structure, within the 1000-message cap
- How long `login`, `reply`, and `edit` wait for the server echo before failing. Builder call: 15 seconds, then a clear error
- Wording of UI labels, as long as the six types are distinguishable
- Whether `raw` stays an event. Builder call: keep `raw`

## Later releases

- Encrypted files
- Moderation and channel helpers
- OAuth, webhooks, and app-event signature checks
- MLS when production requires it
- Public API docs on the ferrovyn.js site
