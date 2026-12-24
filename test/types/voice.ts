import { createReadStream } from 'node:fs';
import { Client } from 'ferrovyn.js';
import { joinVoice, type LeaveReason, type Player, type SongResult } from '@ferrovynjs/voice';

declare const client: Client;

const player: Player = await joinVoice(client, '42');
player.volume = 0.5;
player.on('error', (err, song) => console.error(err.message, song));
player.on('end', (song, result) => {
  const how: SongResult = result;
  return [song, how];
});
player.once('leave', (reason) => {
  const why: LeaveReason = reason;
  return why;
});

const result: SongResult = await player.play('music/first.mp3');
void player.play(new URL('https://example.com/second.ogg'));
void player.play(createReadStream('third.mp3'));
player.skip();
await player.leave();
console.log(result, player.current, player.queue.length, player.left);

// @ts-expect-error not something to play
void player.play(5);
// @ts-expect-error no such event
player.on('finished', () => {});
// @ts-expect-error joinVoice makes players
new Player();
