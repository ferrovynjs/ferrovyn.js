// Plays the audio files of one folder in the caller's voice channel: /play, /skip and /stop.
//
// It needs FFmpeg on the PATH, and what packages/voice depends on:
//   npm install --prefix packages/voice --no-package-lock
//
//   FERROVYN_BOT_TOKEN       the bot's token
//   MUSIC_DIR                folder with audio files (default: music)
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '../index.js'; // 'ferrovyn.js' in your own bot
import { joinVoice } from '../packages/voice/index.js'; // '@ferrovynjs/voice' in your own bot

const musicDir = process.env.MUSIC_DIR ?? 'music';

const client = new Client({
  keysPath: process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json',
  url: process.env.FERROVYN_URL,
});

let player = null;
let place = null; // { channelId, serverId } of the call: a bot can be in one at a time

async function play(where, song) {
  place = where;
  let joined;
  try {
    joined = await joinVoice(client, where.channelId);
  } catch (err) {
    if (!player) place = null;
    throw err;
  }
  place = where;
  if (player !== joined) {
    player = joined;
    joined.on('error', (err) => console.error(err.message));
    joined.on('idle', () => joined.leave());
    joined.on('leave', () => {
      if (player !== joined) return;
      player = null;
      place = null;
    });
  }
  joined.play(join(musicDir, song));
}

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
      // Only names from the folder are played, never a path that someone typed.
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
      if (place && place.channelId !== channelId) {
        await interaction.reply("I'm already playing in another voice channel.");
        return;
      }
      try {
        await play({ channelId, serverId: server.id }, song);
      } catch (err) {
        console.error(`Could not join the call: ${err.message}`);
        await interaction.reply("I can't join that voice channel.");
        return;
      }
      await interaction.reply(`Added ${song}`);
    } else if (place?.serverId !== server.id) {
      await interaction.reply('Nothing is playing here.');
    } else if (interaction.commandName === 'skip') {
      player?.skip();
      await interaction.reply('Skipped.');
    } else if (interaction.commandName === 'stop') {
      await player?.leave();
      await interaction.reply('Stopped.');
    }
  } catch (err) {
    console.error(err.message);
  }
});

client.on('error', (err) => console.error(err.message));

await client.login();
