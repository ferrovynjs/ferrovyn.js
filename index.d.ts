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
  attachments: { index: number; name: string; mime: string; size: number }[];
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

export class Client {
  constructor(options?: ClientOptions);
  login(token?: string): Promise<BotUser>;
  destroy(): void;
  user: BotUser | null;
  servers: Map<Id, Server>;
  application: { commands: { set(commands: Command[]): Promise<void> } };
  nextEvent(): Promise<Record<string, unknown> | null>;
  on(event: string, handler: (...args: any[]) => void): this;
  once(event: string, handler: (...args: any[]) => void): this;
  trustUserKey(userId: Id): void;
  sendRaw(protocolJson: string | Record<string, unknown>): Promise<void>;
}

export class Identity {
  static generate(): Identity;
}
