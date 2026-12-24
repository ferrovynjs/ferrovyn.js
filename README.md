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

OAuth and webhook helpers are exported from `ferrovyn.js`: `createPkce`, `authorizeUrl`, `oauthClient`, `verifyEvent`, and `postWebhook`. Webhook posts are not end-to-end encrypted.

Listen for `error` to see what the server refuses: `client.on('error', (err) => console.error(err.message))`. Without a listener the bot keeps running and those errors are not shown.

Login still needs the key file and the token. `login()` can read the token from `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN`. Ids in events are decimal strings. Communities are servers, and message text is `message.text`.

The repository includes `examples/ping-bot.js` with `/ping`, `/roll`, `/poll`, and a `hello bot` reply.

Optional environment variables:

- `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN`
- `FERROVYN_BOT_KEYS` (default `bot-keys.json`)
- `FERROVYN_URL` (default `wss://api.ferrovyn.com/ws`)

## Links

- Source: [github.com/ferrovynjs/ferrovyn.js](https://github.com/ferrovynjs/ferrovyn.js)
- Ferrovyn: [ferrovyn.com](https://ferrovyn.com)
