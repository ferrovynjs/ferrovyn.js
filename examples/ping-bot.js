import { Bot } from '../index.js';

const token = process.env.FERROVYN_BOT_TOKEN ?? process.env.FERROVYN_TOKEN;
if (!token) {
  console.error('Set FERROVYN_BOT_TOKEN to your bot token (Ferrovyn → Settings → Developer).');
  process.exit(2);
}

const bot = await Bot.login({
  token,
  keysPath: process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json',
  url: process.env.FERROVYN_URL,
});

console.log(`Logged in as ${bot.me.username} (${bot.me.id})`);

bot.command('ping', 'Check that the bot is alive', async (command) => {
  await bot.client.respond(command, {
    embeds: [{
      title: 'Pong!',
      description: 'End-to-end encrypted, both ways.',
      color: '#3f86f2',
    }],
  });
});

bot.command('roll', 'Roll a die', async (command) => {
  const sides = Math.min(1000, Math.max(2, command.argInt('sides') ?? 6));
  const n = 1 + Math.floor(Math.random() * sides);
  await bot.client.respond(command, `${command.user.displayName} rolled **${n}** (d${sides})`);
}, [{ name: 'sides', description: 'How many sides (default 6)', kind: 'integer', required: false }]);

bot.command('poll', 'Start a quick poll', async (command) => {
  const question = command.argStr('question') ?? '?';
  await bot.client.respond(command, {
    embeds: [{
      title: question,
      description: 'React with a thumbs up or thumbs down to vote.',
      footer: `Asked by ${command.user.displayName}`,
    }],
  });
}, [{ name: 'question', description: 'What to ask', kind: 'string', required: true }]);

bot.on('message', async (event) => {
  if (event.message.text.trim().toLowerCase() === 'hello bot') {
    await bot.client.reply(event.message, `Hi ${event.message.author.displayName}!`);
  }
});

bot.on('serverAdded', (event) => {
  console.log(`Added to server ${event.server.name}`);
});

bot.on('stopped', (event) => {
  console.error(`Stopped: ${event.error.message}`);
  process.exit(1);
});

await bot.start();
