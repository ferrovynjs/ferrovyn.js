# @ferrovynjs/voice

Play music and other audio in Ferrovyn voice channels with [ferrovyn.js](https://www.npmjs.com/package/ferrovyn.js). The audio is end-to-end encrypted, and keeps playing while people join and leave.

```bash
npm install ferrovyn.js @ferrovynjs/voice
```

You also need [FFmpeg](https://ffmpeg.org) on the PATH.

## Play something

```js
import { joinVoice } from '@ferrovynjs/voice';

const channelId = client.voice.channelOf(interaction.user.id, interaction.server.id);
const player = await joinVoice(client, channelId);

player.on('error', (err) => console.error(err.message));
player.on('idle', () => player.leave());

player.play('music/first.mp3');
player.play('https://example.com/second.ogg');
```

`play` takes a file path, a web address, a `Buffer` or a readable stream: anything FFmpeg can read. Songs wait in a queue. `await player.play(song)` gives `'finished'`, `'skipped'` or `'failed'` when that song is over.

Don't pass what someone typed straight to `play`. A path would let them play any file your bot can read, and an address can point into your own network.

## The player

- `skip()` ends the current song. `stop()` also empties the queue.
- `pause()` and `resume()`. About half a second still plays after `pause()`.
- `volume` goes from 0 to 2. 1 is unchanged.
- `current`, `queue`, `paused`, `left` and `channelId` say what is going on.
- `leave()` ends everything and leaves the call. Call `joinVoice` again for a new player.

A bot can be in one call at a time. `joinVoice` with the same channel gives the same player, and with another channel it moves the bot there.

If the connection drops, the player joins again by itself and the song goes on.

## Events

- `start` (song) and `end` (song, result)
- `idle`: nothing is left to play.
- `leave` (reason): `left`, `removed`, `refused` or `stopped`. It is always the last event.
- `error` (error, song): a song failed, or joining again failed. Without a listener these are not shown.
