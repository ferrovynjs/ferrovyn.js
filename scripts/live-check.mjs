// Checks this library against a real Ferrovyn server and prints PASS, FAIL or SKIP.
//
// Use a test bot on a test server. It posts in the text channel and deletes
// what it posted there. Settings come from the environment:
//
//   FERROVYN_URL            required, so it never reaches production by accident
//   FERROVYN_BOT_TOKEN      required (or FERROVYN_TOKEN)
//   FERROVYN_TEST_CHANNEL   required, id of a text channel the bot can use
//   FERROVYN_TEST_VOICE     id of a voice channel (voice is skipped without it)
//   FERROVYN_BOT_KEYS       the bot's key file (default bot-keys.json)
//
// Exit code: 0 all passed, 1 something failed, 2 nothing failed but some were skipped.
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { ActivityType, Client } from '../index.js';

const env = process.env;
const url = env.FERROVYN_URL;
const token = env.FERROVYN_BOT_TOKEN ?? env.FERROVYN_TOKEN;
const channelId = env.FERROVYN_TEST_CHANNEL;
const voiceId = env.FERROVYN_TEST_VOICE;
const keysPath = env.FERROVYN_BOT_KEYS ?? 'bot-keys.json';

const unset = [
  ['FERROVYN_URL', url],
  ['FERROVYN_BOT_TOKEN', token],
  ['FERROVYN_TEST_CHANNEL', channelId],
].filter(([, value]) => !value).map(([name]) => name);
if (unset.length) {
  console.error(`Set these first: ${unset.join(', ')}`);
  process.exit(1);
}

class Skip extends Error {}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const results = [];
const serverErrors = [];
const posted = [];

const client = new Client({
  url,
  keysPath,
  // Long enough to type a message while the bot is offline (10 to 20 seconds).
  reconnect: { initialDelayMs: 20000, maxDelayMs: 20000 },
});
client.on('error', (err) => serverErrors.push(err.message));

function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: nothing after ${ms / 1000} seconds`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

async function check(name, run) {
  serverErrors.length = 0;
  let status = 'PASS';
  let detail = '';
  try {
    detail = (await run()) ?? '';
    assert(!serverErrors.length, `the server refused something: ${serverErrors.join('; ')}`);
  } catch (err) {
    status = err instanceof Skip ? 'SKIP' : 'FAIL';
    detail = err.message;
  }
  results.push({ name, status });
  console.log(`${status}  ${name}${detail ? ` (${detail})` : ''}`);
  return status === 'PASS';
}

async function confirm(question) {
  const answer = (await rl.question(`      ${question} [y/n, s to skip] `)).trim().toLowerCase();
  if (answer.startsWith('s')) throw new Skip('not looked at');
  assert(answer.startsWith('y'), 'you answered no');
}

// The server handles one connection's requests in order, so a refusal of
// anything sent earlier arrives before this answer.
function settle() {
  return within(client.fetchHistory(channelId), 15000, 'history');
}

async function send(channel, outgoing) {
  const message = await channel.send(outgoing);
  posted.push(message);
  return message;
}

async function checkFile(channel, bytes) {
  const sent = await send(channel, { text: 'live check: file', files: [{ name: 'check.bin', data: bytes }] });
  assert(sent.attachments.length === 1, 'the message has no attachment');
  const got = await within(sent.attachments[0].download(), 60000, 'download');
  assert(Buffer.compare(Buffer.from(got), bytes) === 0, 'the downloaded bytes are different');
}

function textChannel() {
  for (const server of client.servers.values()) {
    const found = server.channels.find((channel) => channel.id === channelId);
    if (found) return found;
  }
  throw new Error(`the bot can't see channel ${channelId}; add it to that server first`);
}

async function main() {
  let channel;
  const ready = await check('log in and find the test channel', async () => {
    await client.login(token);
    channel = textChannel();
    return client.user.username;
  });
  if (!ready) return;

  const activities = [
    ['Playing', 'Live check', { type: ActivityType.Playing }],
    ['Streaming', 'Live check', { type: ActivityType.Streaming, url: 'https://ferrovyn.com/' }],
    ['Custom', 'Running the live check', { type: ActivityType.Custom }],
  ];
  for (const [label, name, options] of activities) {
    await check(`${label} activity`, async () => {
      await client.user.setActivity(name, options);
      await settle();
      assert(!serverErrors.length, `the server refused it: ${serverErrors.join('; ')}`);
      await confirm(`Open the bot's profile. Does it show ${label} "${name}"?`);
    });
  }
  await check('clear the activity', async () => {
    await client.user.setActivity(null);
    await settle();
  });

  await check('send, edit, react and delete', async () => {
    const message = await send(channel, 'live check: message');
    const edited = await message.edit('live check: edited');
    assert(edited.text === 'live check: edited', 'the edit came back with other text');
    const added = within(new Promise((resolve) => client.once('messageReactionAdd', resolve)), 15000, 'reaction');
    await Promise.all([added, message.react('👍')]);
    const deleted = within(new Promise((resolve) => client.once('messageDelete', resolve)), 15000, 'delete');
    await Promise.all([deleted, message.delete()]);
    posted.splice(posted.indexOf(message), 1);
  });
  await check('overlapping sends keep their own text', async () => {
    const texts = ['one', 'two', 'three'].map((n) => `live check: ${n}`);
    const sent = await Promise.all(texts.map((text) => send(channel, text)));
    assert(sent.every((message, i) => message.text === texts[i]), 'a send returned another message');
  });
  await check('small file, sent and downloaded', () => checkFile(channel, randomBytes(2048)));
  await check('file in two chunks, sent and downloaded', () => checkFile(channel, randomBytes(8 * 1024 * 1024 + 1)));

  await check('join and leave voice', async () => {
    if (!voiceId) throw new Skip('FERROVYN_TEST_VOICE is not set');
    const session = await client.voice.join(voiceId);
    assert(session.channelId === voiceId, 'joined another channel');
    await client.voice.leave();
    return session.livekit ? 'with a LiveKit session' : 'without a LiveKit session, so the bot would get no media';
  });

  await check('react and send a file in a direct message', async () => {
    const heard = [];
    const listen = (message) => { if (message.serverId === null) heard.push(message); };
    client.on('messageCreate', listen);
    try {
      const answer = await rl.question('      Send the bot a direct message, then press Enter [s to skip] ');
      if (answer.trim().toLowerCase().startsWith('s')) throw new Skip('no direct message sent');
      await settle();
      assert(heard.length, 'the bot did not receive a direct message');
      await heard[0].react('👍');
      await checkFile(heard[0].channel, randomBytes(2048));
      await settle();
    } finally {
      client.off('messageCreate', listen);
    }
  });

  await check('reconnect resumes and brings back a missed message', async () => {
    const heard = [];
    const listen = (message) => { if (message.channelId === channelId) heard.push(message); };
    client.on('messageCreate', listen);
    let back = false;
    const resumed = new Promise((resolve) => client.once('resumed', resolve));
    client.once('ready', () => { back = true; });
    try {
      client.ws.terminate();
      const code = `resume ${randomBytes(2).toString('hex')}`;
      console.log(`      The bot is offline for about 10 seconds. Post this in the test channel now: ${code}`);
      await within(resumed, 60000, 'resume');
      assert(back, 'the bot did not log in again');
      const missed = heard.find((message) => message.text.trim() === code);
      if (!missed) throw new Skip('it resumed, but nobody posted the code while it was offline');
    } finally {
      client.off('messageCreate', listen);
    }
  });
}

try {
  await main();
} finally {
  for (const message of posted) await message.delete().catch(() => {});
  // Lets the deletes reach the server before the connection closes.
  if (posted.length) await settle().catch(() => {});
  client.destroy();
  rl.close();
}

const count = (status) => results.filter((result) => result.status === status).length;
console.log(`\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIP')} skipped`);
process.exitCode = count('FAIL') ? 1 : count('SKIP') ? 2 : 0;
