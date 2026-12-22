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
import { Bot } from 'ferrovyn.js';

const bot = await Bot.login({
  token: process.env.FERROVYN_BOT_TOKEN,
  keysPath: 'bot-keys.json',
});

bot.command('ping', 'Check that the bot is alive', async (command) => {
  await bot.client.respond(command, 'pong');
});

bot.on('message', async (event) => {
  if (event.message.text === 'hello bot') {
    await bot.client.reply(event.message, `Hi ${event.message.author.displayName}!`);
  }
});

await bot.start();
```

`Client.connect({ token, keysPath })` is the lower-level API. Ids in events are decimal strings.

The repository includes `examples/ping-bot.js` with `/ping`, `/roll`, `/poll`, and a `hello bot` reply.

Optional environment variables:

- `FERROVYN_BOT_TOKEN` or `FERROVYN_TOKEN`
- `FERROVYN_BOT_KEYS` (default `bot-keys.json`)
- `FERROVYN_URL` (default `wss://api.ferrovyn.com/ws`)

## Releases

GitHub Actions publishes to npm when a version tag is pushed. The tag must match `package.json`, for example `v0.0.2` for version `0.0.2`.

```bash
npm version patch
git push origin main --follow-tags
```

## Links

- Source: [github.com/ferrovynjs/ferrovyn.js](https://github.com/ferrovynjs/ferrovyn.js)
- Ferrovyn: [ferrovyn.com](https://ferrovyn.com)
