# ferrovyn.js

ferrovyn.js is a Node.js library for Ferrovyn bots. The bot holds its own encryption keys, so the Ferrovyn server cannot read the messages it sends or receives.

## Installation

Node.js 18 or newer is required.

```bash
npm install ferrovyn.js
yarn add ferrovyn.js
pnpm add ferrovyn.js
bun add ferrovyn.js
```

## Create a bot

1. In Ferrovyn, open **Settings → Developer** and create a bot.
2. Copy the token. It looks like `123456789.secret`.
3. Run the bot. On first start it creates `bot-keys.json`. Keep that file: later logins need the same keys.
4. After the bot has connected once, add it to a server you own in **Server settings → Bots** by username.

Bots use the permissions the server already gives members. There are no intents to enable and no extra permission checklist.

## Example usage

```js
import { ActivityType, Client } from 'ferrovyn.js';

const client = new Client({ keysPath: 'bot-keys.json' });

client.once('ready', async () => {
  await client.application.commands.set([
    { name: 'ping', description: 'Check that the bot is alive' },
  ]);
  await client.user.setActivity('Ferrovyn', { type: ActivityType.Playing });
});

client.on('messageCreate', async (message) => {
  if (message.text === 'hello bot') {
    await message.reply(`Hi ${message.author.displayName}!`);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (interaction.commandName === 'ping') await interaction.reply('pong');
});

await client.login(process.env.FERROVYN_BOT_TOKEN);
```

A channel can send encrypted files with `channel.send({ text: 'log', files: [{ name: 'out.txt', data: bytes }] })`. `message.attachments[0].download()` returns the decrypted bytes. File keys stay inside the encrypted message.

`client.voice.join(channelId)` joins a voice channel and returns the LiveKit session the bot uses for media. `client.voice.leave()` leaves. A bot can also join calls in group direct messages. One-to-one calls are only for friends, so the server refuses bots there.

`client.voice.channelOf(userId, serverId)` tells which voice channel someone is in, so a command can join its caller:

```js
const channelId = client.voice.channelOf(interaction.user.id, interaction.server.id);
if (channelId) await client.voice.join(channelId);
else await interaction.reply('Join a voice channel first.');
```

It returns `null` when they are in no voice channel the bot can see in that server, and throws while the bot is not connected. `interaction.server` is `null` in direct messages.

### Voice encryption

Calls are end-to-end encrypted, and the Ferrovyn app plays nothing it can't decrypt. The library makes the bot's key, sends it to the people in the call, answers people who ask for it, and replaces it whenever someone joins or leaves. Your bot gives the keys to its media client (not included):

```js
// Listen before joining: keys can arrive before your media client is connected.
client.on('voiceKey', ({ userId, id, key }) => { /* decrypt this person's audio with it */ });
client.on('voiceKeyChange', ({ id, key }) => { /* encrypt the bot's audio with it from now on */ });

const call = await client.voice.join(channelId);
// Connect with call.livekit and start encrypting with call.key.key at index call.key.id.
```

- `id` is the key index, 0 to 255. `key` is 32 bytes. LiveKit's Node client refuses index 255: the bot's own keys never use it, but someone else's `voiceKey` can.
- A bot that ignores `voiceKeyChange` goes silent for people who join later.
- `voiceMemberJoin` and `voiceMemberLeave` give the `channelId` and `userId` of people in the bot's call.
- `client.voice.requestKey(userId)` asks someone for their key again.
- A person whose security key changed gets no voice key, and `error` says so. `client.trustUserKey(userId)` accepts the new one.
- A dropped connection ends the call. Join again after `ready`.
- Keys are never in the `event` stream. `key` is also left out when you log, spread or `JSON.stringify` these objects, so read it by name.

### Music bots

[`@ferrovynjs/voice`](packages/voice) plays audio in a voice channel and handles the keys and lost connections for you.

`examples/music-bot.js` uses it to play a folder of audio files with `/play`, `/skip` and `/stop`. `/play` joins the voice channel of whoever used it. A bot can be in one call at a time, so until the music ends, `/play` from another channel is refused.

`ferrovyn.js` also exports `verifyEvent` for app events, `postWebhook`, and everything in [`@ferrovynjs/oauth`](packages/oauth). Webhook posts are not end-to-end encrypted.

Listen for `error` to see what the server refuses: `client.on('error', (err) => console.error(err.message))`. Without a listener the bot keeps running and those errors are not shown.

Login still needs the key file and the token. `login()` can read the token from `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN`. Ids in events are decimal strings. Communities are servers, and message text is `message.text`.

The repository includes `examples/ping-bot.js` with `/ping`, `/roll`, `/poll`, and a `hello bot` reply.

Optional environment variables:

- `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN`
- `FERROVYN_BOT_KEYS` (default `bot-keys.json`)
- `FERROVYN_URL` (default `wss://api.ferrovyn.com/ws`)

## Packages

[`@ferrovynjs/builders`](packages/builders) builds slash commands and embeds step by step, and reports mistakes early. It comes with ferrovyn.js: `import { CommandBuilder, EmbedBuilder } from 'ferrovyn.js'`. Plain objects work too.

[`@ferrovynjs/voice`](packages/voice) plays music and other audio in voice channels.

[`@ferrovynjs/oauth`](packages/oauth) adds "Log in with Ferrovyn" to a website or app. It comes with ferrovyn.js, and also works without a bot.

## Links

- Source: [github.com/ferrovynjs/ferrovyn.js](https://github.com/ferrovynjs/ferrovyn.js)
- Ferrovyn: [ferrovyn.com](https://ferrovyn.com)
