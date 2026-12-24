export type Id = string;

export interface ClientOptions {
  keysPath?: string;
  url?: string;
  pinsPath?: string;
  reconnect?: boolean | { enabled?: boolean; initialDelayMs?: number; maxDelayMs?: number; maxAttempts?: number };
  heartbeat?: { intervalMs?: number; timeoutMs?: number };
  waitOnRateLimit?: boolean;
  receiveOwnMessages?: boolean;
}

export interface Author {
  id: Id;
  handle: string;
  username: string;
  displayName: string;
  bot: boolean;
}

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface Embed {
  title?: string;
  description?: string;
  color?: string;
  fields?: EmbedField[];
  footer?: string;
  url?: string;
}

export interface OutgoingMessage {
  text?: string;
  embeds?: Embed[];
  mentionUsers?: Id[];
  replyTo?: { id: Id; author: Id };
  files?: { name: string; data: Uint8Array | Buffer; mime?: string }[];
}

export interface Channel {
  id: Id;
  serverId: Id | null;
  server: Server | null;
  messages: {
    fetch(options?: { before?: Id }): Promise<{ channelId: Id; messages: Message[]; hasMore: boolean }>;
  };
  send(outgoing: string | OutgoingMessage): Promise<Message>;
  sendTyping(): Promise<void> | void;
}

export interface Server {
  id: Id;
  name: string;
  channels: Channel[];
}

export interface Reaction {
  emoji: string;
  users: { remove(): Promise<void> };
}

export interface Message {
  id: Id;
  channelId: Id;
  serverId: Id | null;
  author: Author;
  text: string;
  embeds: Embed[];
  attachments: { index: number; name: string; mime: string; size: number; download(): Promise<Uint8Array> }[];
  replyTo: { id: Id; author: Id } | null;
  createdTimestamp: number;
  editedTimestamp: number | null;
  skipped: string[];
  reactions: Reaction[];
  channel: Channel;
  server: Server | null;
  reply(outgoing: string | OutgoingMessage): Promise<Message>;
  edit(outgoing: string | OutgoingMessage): Promise<Message>;
  delete(): Promise<void>;
  react(emoji: string): Promise<void>;
}

export interface CommandOption {
  name: string;
  description: string;
  kind: 'string' | 'integer' | 'boolean' | 'user';
  required: boolean;
}

export interface Command {
  name: string;
  description: string;
  options?: CommandOption[];
}

export interface CommandInteraction {
  commandName: string;
  user: Author;
  channel: Channel;
  server: Server | null;
  options: {
    getString(name: string): string | undefined;
    getInteger(name: string): number | undefined;
    getBoolean(name: string): boolean | undefined;
    getUser(name: string): Id | undefined;
  };
  reply(outgoing: string | OutgoingMessage): Promise<Message>;
}

export class FerrovynError extends Error {
  kind: string;
  code: number;
  retryAfterMs?: number;
}

export const ActivityType: {
  Playing: 'playing';
  Streaming: 'streaming';
  Listening: 'listening';
  Watching: 'watching';
  Custom: 'custom';
  Competing: 'competing';
};

export interface BotUser extends Author {
  setStatus(status: 'online' | 'idle' | 'dnd' | 'invisible'): Promise<void>;
  setActivity(name: string | null, options?: { type?: typeof ActivityType[keyof typeof ActivityType]; url?: string; state?: string }): Promise<void>;
}

/** A voice encryption key. `key` is not enumerable, so logging, spreading or JSON leaves it out. */
export interface VoiceKey {
  /** Key index, 0 to 255. */
  id: number;
  /** 32 bytes. */
  readonly key: Uint8Array;
}

/** The bot's own key was replaced and sent out: encrypt with this one from now on. */
export interface VoiceKeyChange extends VoiceKey {
  channelId: Id;
}

/** Someone's key: use it to decrypt what they send. */
export interface ReceivedVoiceKey extends VoiceKey {
  channelId: Id;
  userId: Id;
}

export interface VoiceMember {
  channelId: Id;
  userId: Id;
}

export interface VoiceSession {
  channelId: Id;
  peers: Id[];
  livekit: { url: string; token: string; region: string } | null;
  sfu: boolean;
  /** The bot's first key. `voiceKeyChange` brings the next ones. */
  key: VoiceKey;
}

export class Client {
  constructor(options?: ClientOptions);
  login(token?: string): Promise<BotUser>;
  /** Stops the client for good. To log in again, create a new Client. */
  destroy(): void;
  user: BotUser | null;
  servers: Map<Id, Server>;
  application: { commands: { set(commands: Command[]): Promise<void> } };
  /** Pulls the next event. Until the first call, only the latest 1000 events are kept. */
  nextEvent(): Promise<Record<string, unknown> | null>;
  on(event: 'voiceKey', handler: (key: ReceivedVoiceKey) => void): this;
  on(event: 'voiceKeyChange', handler: (key: VoiceKeyChange) => void): this;
  on(event: 'voiceMemberJoin' | 'voiceMemberLeave', handler: (member: VoiceMember) => void): this;
  on(event: string, handler: (...args: any[]) => void): this;
  once(event: 'voiceKey', handler: (key: ReceivedVoiceKey) => void): this;
  once(event: 'voiceKeyChange', handler: (key: VoiceKeyChange) => void): this;
  once(event: 'voiceMemberJoin' | 'voiceMemberLeave', handler: (member: VoiceMember) => void): this;
  once(event: string, handler: (...args: any[]) => void): this;
  trustUserKey(userId: Id): void;
  sendRaw(protocolJson: string | Record<string, unknown>): Promise<void>;
  voice: {
    join(channelId: Id): Promise<VoiceSession>;
    leave(): Promise<void>;
    /**
     * The voice channel someone is in, or null when they are in none that the bot can see in that server.
     * Throws while the bot is not connected.
     */
    channelOf(userId: Id, serverId: Id): Id | null;
    /** Asks someone in the call for their key. It arrives as `voiceKey`. */
    requestKey(userId: Id): Promise<void>;
  };
}

export function createPkce(verifier?: string): { verifier: string; challenge: string; method: 'S256' };
export function randomState(): string;
export function authorizeUrl(site: string, request: { clientId: string; redirectUri?: string; scopes?: string[]; state?: string; codeChallenge?: string; permissions?: number }): string;
export function oauthClient(options: { site?: string; clientId: string; clientSecret?: string }): {
  exchangeCode(code: string, options?: { redirectUri?: string; verifier?: string }): Promise<Record<string, unknown>>;
  refresh(refreshToken: string, options?: { scope?: string }): Promise<Record<string, unknown>>;
  revoke(token: string): Promise<Record<string, unknown>>;
  me(accessToken: string): Promise<Record<string, unknown>>;
  servers(accessToken: string): Promise<Record<string, unknown>>;
};
export function verifySignature(publicKeyHex: string, timestamp: string, signatureHex: string, body: Uint8Array | string, now?: number): true;
export function verifyEvent(publicKeyHex: string, headers: Record<string, string>, body: Uint8Array | string, now?: number): Record<string, unknown>;
export function postWebhook(url: string, message: { content?: string; text?: string; username?: string }): Promise<{ id: string; channel_id: string }>;

export class Identity {
  static generate(): Identity;
}

export { CommandBuilder, EmbedBuilder } from '@ferrovynjs/builders';
