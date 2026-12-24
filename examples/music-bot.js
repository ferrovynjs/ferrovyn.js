// Plays the audio files of one folder in the caller's voice channel: /play, /skip and /stop.
//
// Besides ferrovyn.js it needs FFmpeg on the PATH and LiveKit's Node client:
//   npm install @livekit/rtc-node@1.2.4
//
//   FERROVYN_BOT_TOKEN       the bot's token
//   MUSIC_DIR                folder with audio files (default: music)
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AudioFrame, AudioSource, EncryptionType, LocalAudioTrack, Room, RoomEvent, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { E2eeRequest, FfiRequest, FrameCryptorSetKeyIndexRequest, KeyDerivationFunction, livekitFfiRequest } from '@livekit/rtc-ffi-bindings';
import { Client } from '../index.js';

const RATE = 48000;
const CHANNELS = 2;
const FRAME_BYTES = (RATE / 50) * CHANNELS * 2; // 20 ms of 16-bit audio

const musicDir = process.env.MUSIC_DIR ?? 'music';

const client = new Client({
  keysPath: process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json',
  url: process.env.FERROVYN_URL,
});

const queue = [];
let playing = null; // { channelId, serverId, textChannel }: a bot can be in one call at a time
let active = false; // the bot should be in the call
let running = false; // run() is busy
let media = null; // { room, source, publication } while connected
let key = null; // the key to encrypt with now
let decoder = null; // FFmpeg, for the current song
let connecting = null;

// ───── voice ─────

// Encrypts with the current key from the next audio frame on. rtc-node 1.2.4's own
// FrameCryptor.setKeyIndex leaves out the track and fails, so this sends the request itself.
function useKey() {
  if (!media) return;
  const { room, publication } = media;
  room.e2eeManager.keyProvider.setSharedKey(key.key, key.id);
  const value = new E2eeRequest({
    roomHandle: room.e2eeManager.roomHandle,
    message: {
      case: 'cryptorSetKeyIndex',
      value: new FrameCryptorSetKeyIndexRequest({
        participantIdentity: room.localParticipant.identity,
        trackSid: publication.sid,
        keyIndex: key.id,
      }),
    },
  });
  livekitFfiRequest(new FfiRequest({ message: { case: 'e2ee', value } }).toBinary());
}

async function connect() {
  const call = await client.voice.join(playing.channelId);
  if (!call.livekit) throw new Error('This call does not run on LiveKit');
  key = call.key;
  const room = new Room();
  await room.connect(call.livekit.url, call.livekit.token, {
    autoSubscribe: false,
    dynacast: false,
    encryption: {
      encryptionType: EncryptionType.GCM,
      // What the Ferrovyn app uses.
      keyProviderOptions: {
        sharedKey: key.key,
        ratchetSalt: new TextEncoder().encode('LKFrameEncryptionKey'),
        ratchetWindowSize: 0,
        failureTolerance: -1,
        keyRingSize: 256,
        keyDerivationFunction: KeyDerivationFunction.HKDF,
      },
    },
  });
  room.e2eeManager.setEnabled(true);
  const source = new AudioSource(RATE, CHANNELS);
  const track = LocalAudioTrack.createAudioTrack('music', source);
  const publication = await room.localParticipant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
  media = { room, source, publication };
  useKey();
  // A full reconnect publishes the track again, which starts at key 0.
  room.on(RoomEvent.Reconnected, useKey);
  room.on(RoomEvent.Disconnected, () => {
    if (media?.room !== room) return;
    media = null;
    stayConnected();
  });
}

// Joins, and joins again after a lost connection, until the bot is told to stop.
function stayConnected() {
  connecting ??= (async () => {
    while (active && !media) {
      try {
        await connect();
      } catch (err) {
        console.error(`Could not join the call: ${err.message}`);
        // Trying again won't help when the bot may not join, or the channel is gone.
        if (err.kind === 'forbidden' || err.kind === 'not_found') {
          stop();
          playing.textChannel.send("I can't join that voice channel.").catch((failed) => console.error(failed.message));
          return;
        }
        await sleep(3000);
      }
    }
  })().finally(() => { connecting = null; });
  return connecting;
}

async function disconnect() {
  const old = media;
  media = null;
  await old?.room.disconnect();
}

client.on('voiceKeyChange', (change) => {
  key = change;
  useKey();
});

client.on('disconnected', () => { disconnect().catch(() => {}); });
client.on('ready', () => { if (active) stayConnected(); });
client.on('voiceLeave', stop); // Someone removed the bot from the call.

// ───── music ─────

async function send(bytes) {
  const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  while (active) {
    // Music waits here while the bot is reconnecting.
    if (!media) {
      await sleep(100);
      continue;
    }
    try {
      await media.source.captureFrame(new AudioFrame(samples, RATE, CHANNELS, samples.length / CHANNELS));
      return;
    } catch {
      await sleep(100);
    }
  }
}

async function playFile(file) {
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', join(musicDir, file), '-vn', '-f', 's16le', '-ar', RATE, '-ac', CHANNELS, 'pipe:1'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  decoder = ffmpeg;
  ffmpeg.on('error', (err) => console.error(`Could not start FFmpeg: ${err.message}`));
  let rest = Buffer.alloc(0);
  try {
    for await (const chunk of ffmpeg.stdout) {
      rest = Buffer.concat([rest, chunk]);
      while (rest.length >= FRAME_BYTES && decoder === ffmpeg) {
        await send(rest.subarray(0, FRAME_BYTES));
        rest = rest.subarray(FRAME_BYTES);
      }
      if (decoder !== ffmpeg) break;
    }
    if (decoder === ffmpeg) await media?.source.waitForPlayout();
  } finally {
    ffmpeg.kill();
  }
}

function skip() {
  decoder?.kill();
  decoder = null;
  media?.source.clearQueue();
}

function stop() {
  active = false;
  queue.length = 0;
  skip();
}

async function run() {
  if (running) return;
  running = true;
  while (queue.length) {
    active = true;
    await stayConnected();
    while (active && queue.length) await playFile(queue.shift());
    active = false;
    await connecting;
    await disconnect();
    await client.voice.leave().catch(() => {});
  }
  playing = null;
  running = false;
}

// ───── commands ─────

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.username}`);
  await client.application.commands.set([
    { name: 'play', description: 'Play a song', options: [{ name: 'song', description: 'Part of the file name', kind: 'string', required: true }] },
    { name: 'skip', description: 'Skip this song' },
    { name: 'stop', description: 'Stop the music' },
  ]);
});

client.on('interactionCreate', async (interaction) => {
  try {
    const { server } = interaction;
    if (!server) {
      await interaction.reply('Use this in a server.');
      return;
    }
    if (interaction.commandName === 'play') {
      // Only names from the folder reach FFmpeg, never what someone typed.
      const wanted = (interaction.options.getString('song') ?? '').toLowerCase();
      const song = (await readdir(musicDir)).find((name) => name.toLowerCase().includes(wanted));
      if (!song) {
        await interaction.reply('No song with that name.');
        return;
      }
      const channelId = client.voice.channelOf(interaction.user.id, server.id);
      if (!channelId) {
        await interaction.reply('Join a voice channel first.');
        return;
      }
      if (playing && playing.channelId !== channelId) {
        await interaction.reply("I'm already playing in another voice channel.");
        return;
      }
      playing ??= { channelId, serverId: server.id, textChannel: interaction.channel };
      queue.push(song);
      run().catch((err) => console.error(err.message));
      await interaction.reply(`Added ${song}`);
    } else if (playing?.serverId !== server.id) {
      await interaction.reply('Nothing is playing here.');
    } else if (interaction.commandName === 'skip') {
      skip();
      await interaction.reply('Skipped.');
    } else if (interaction.commandName === 'stop') {
      stop();
      await interaction.reply('Stopped.');
    }
  } catch (err) {
    console.error(err.message);
  }
});

client.on('error', (err) => console.error(err.message));

await client.login();
