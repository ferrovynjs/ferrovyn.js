import { decode } from './src/decode.js';
import { connect } from './src/livekit.js';
import { createJoinVoice } from './src/player.js';

/** Joins a voice channel and returns the `Player` that plays audio there. */
export const joinVoice = createJoinVoice({ connect, decode, retryMs: 3000 });
export { Player } from './src/player.js';
