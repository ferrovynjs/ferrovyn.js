import { ActivityType, Client, type CommandInteraction, type Message } from '../index.js';

const client = new Client({
  keysPath: process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json',
  url: process.env.FERROVYN_URL,
});

client.once('ready', async () => {
  console.log(`Logged in as ${client.user?.username} (${client.user?.id})`);
  await client.application.commands.set([
    { name: 'ping', description: 'Check that the bot is alive' },
    {
      name: 'roll',
      description: 'Roll a die',
      options: [{ name: 'sides', description: 'How many sides (default 6)', kind: 'integer', required: false }],
    },
    {
      name: 'poll',
      description: 'Start a quick poll',
      options: [{ name: 'question', description: 'What to ask', kind: 'string', required: true }],
    },
  ]);
  await client.user?.setActivity('Ferrovyn', { type: ActivityType.Playing });
});

client.on('interactionCreate', async (interaction: CommandInteraction) => {
  if (interaction.commandName === 'ping') {
    await interaction.reply({
      embeds: [{
        title: 'Pong!',
        description: 'End-to-end encrypted, both ways.',
        color: '#3f86f2',
      }],
    });
    return;
  }
  if (interaction.commandName === 'roll') {
    const sides = Math.min(1000, Math.max(2, interaction.options.getInteger('sides') ?? 6));
    const n = 1 + Math.floor(Math.random() * sides);
    await interaction.reply(`${interaction.user.displayName} rolled **${n}** (d${sides})`);
    return;
  }
  if (interaction.commandName === 'poll') {
    const question = interaction.options.getString('question') ?? '?';
    await interaction.reply({
      embeds: [{
        title: question,
        description: 'React with a thumbs up or thumbs down to vote.',
        footer: `Asked by ${interaction.user.displayName}`,
      }],
    });
  }
});

client.on('messageCreate', async (message: Message) => {
  if (message.text.trim().toLowerCase() === 'hello bot') {
    await message.reply(`Hi ${message.author.displayName}!`);
  }
});

client.on('serverCreate', (server: { name: string }) => {
  console.log(`Added to server ${server.name}`);
});

await client.login(process.env.FERROVYN_BOT_TOKEN ?? process.env.FERROVYN_TOKEN);
