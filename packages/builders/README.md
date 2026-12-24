# @ferrovynjs/builders

Build slash commands and embeds for [ferrovyn.js](https://www.npmjs.com/package/ferrovyn.js) bots. Mistakes such as an invalid command name throw an error right away, with the reason.

```bash
npm install ferrovyn.js @ferrovynjs/builders
```

## Slash commands

```js
import { CommandBuilder } from '@ferrovynjs/builders';

await client.application.commands.set([
  new CommandBuilder()
    .setName('play')
    .setDescription('Play a song')
    .addStringOption('song', 'Part of the file name', { required: true })
    .addIntegerOption('volume', 'From 1 to 100'),
]);
```

There is also `addBooleanOption` and `addUserOption`. Options are optional for people unless you pass `{ required: true }`.

- Names have 1 to 32 characters: `a-z`, `0-9`, `_` or `-`.
- Descriptions have up to 100 characters.
- A command has up to 10 options, and a bot up to 50 commands.

## Embeds

```js
import { EmbedBuilder } from '@ferrovynjs/builders';

await channel.send({
  embeds: [
    new EmbedBuilder()
      .setTitle('Now playing')
      .setDescription('A song')
      .setUrl('https://example.com/song')
      .setColor('#3f86f2')
      .addField('Length', '3:20', { inline: true })
      .addField('Asked by', 'Alice', { inline: true })
      .setFooter('Music bot'),
  ],
});
```

Colors can be `'#3f86f2'` or `0x3f86f2`. A message has up to 10 embeds.

You don't need this package: plain objects with the same fields work too.
