// Only type checked, never run. A line under @ts-expect-error must not compile.
import { ActivityType, Client, FerrovynError, type Message, type VoiceSession } from 'ferrovyn.js';

const client = new Client({ keysPath: 'bot-keys.json', reconnect: { maxAttempts: 3 } });

client.once('ready', async () => {
  await client.application.commands.set([{ name: 'ping', description: 'Hi' }]);
  await client.user?.setActivity('Music', { type: ActivityType.Listening });
  // @ts-expect-error not a status
  await client.user?.setStatus('asleep');
});

client.on('messageCreate', async (message: Message) => {
  const sent: Message = await message.reply({ text: 'Hi', embeds: [{ title: 'Hello' }] });
  await sent.edit('Hello');
  await sent.react('👍');
  // @ts-expect-error text is a string
  await message.channel.send({ text: 5 });
});

client.on('voiceKey', ({ userId, id, key }) => {
  const parts: [string, number, Uint8Array] = [userId, id, key];
  return parts;
});
client.on('voiceKeyChange', (change) => {
  // @ts-expect-error the bot's own key has no user
  return change.userId;
});

const call: VoiceSession = await client.voice.join('42');
const token: string | undefined = call.livekit?.token;
const channelId: string | null = client.voice.channelOf('1', '5');

try {
  await client.login();
} catch (err) {
  if (err instanceof FerrovynError) console.error(err.kind, err.code, token, channelId);
}
