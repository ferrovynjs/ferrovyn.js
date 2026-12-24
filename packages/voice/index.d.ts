import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import type { Client } from 'ferrovyn.js';

/** A file path, an http or https address, a file URL, the bytes of a file, or a stream. */
export type AudioInput = string | URL | Uint8Array | Readable;

export type SongResult = 'finished' | 'skipped' | 'failed';

/**
 * - `left`: you called `leave()`, or joined another channel
 * - `removed`: someone removed the bot from the call
 * - `refused`: the bot lost the call and may not join it again
 * - `stopped`: the client was stopped
 */
export type LeaveReason = 'left' | 'removed' | 'refused' | 'stopped';

export interface PlayerEvents {
  start: [song: AudioInput];
  end: [song: AudioInput, result: SongResult];
  /** Nothing is left to play. */
  idle: [];
  /** The player is over. Always the last event. */
  leave: [reason: LeaveReason];
  /** A song that failed, or a try to join again that failed (without `song`). */
  error: [error: Error, song?: AudioInput];
}

/** Plays audio in one voice channel until it leaves. Get one from `joinVoice`. */
export class Player extends EventEmitter {
  private constructor();
  readonly channelId: string;
  readonly current: AudioInput | null;
  /** What plays after `current`. */
  readonly queue: AudioInput[];
  readonly paused: boolean;
  /** True once the player has left. It can't be used again. */
  readonly left: boolean;
  /** 0 to 2, where 1 is unchanged. */
  volume: number;
  /** Adds a song to the queue. Resolves when it is over, and never rejects. */
  play(song: AudioInput): Promise<SongResult>;
  /** Ends the current song. */
  skip(): void;
  /** Ends the current song and empties the queue. The bot stays in the call. */
  stop(): void;
  pause(): void;
  resume(): void;
  leave(): Promise<void>;
  on<K extends keyof PlayerEvents>(event: K, listener: (...args: PlayerEvents[K]) => void): this;
  once<K extends keyof PlayerEvents>(event: K, listener: (...args: PlayerEvents[K]) => void): this;
  off<K extends keyof PlayerEvents>(event: K, listener: (...args: PlayerEvents[K]) => void): this;
}

/**
 * Joins a voice channel. The same channel gives the same player; another channel moves the bot,
 * because a bot can be in one call at a time. Rejects when the bot can't join.
 */
export function joinVoice(client: Client, channelId: string | number | bigint): Promise<Player>;
