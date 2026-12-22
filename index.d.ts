export type Id = string;

export interface ConnectOptions {
  token: string;
  keysPath: string;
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

export interface Message {
  id: Id;
  channelId: Id;
  serverId: Id | null;
  author: Author;
  text: string;
  embeds: Embed[];
  attachments: { index: number; name: string; mime: string; size: number }[];
  replyTo: { id: Id; author: Id } | null;
  created: number;
  edited: number | null;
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

export interface CommandInvocation {
  name: string;
  args: Record<string, unknown>;
  channelId: Id;
  serverId: Id | null;
  messageId: Id;
  user: Author;
  argStr(name: string): string | undefined;
  argInt(name: string): number | undefined;
  argBool(name: string): boolean | undefined;
}

export class FerrovynError extends Error {
  kind: string;
  code: number;
  retryAfterMs?: number;
}

export class Client {
  me: { id: Id; username: string; displayName: string; bot: boolean } | null;
  static connect(options: ConnectOptions): Promise<Client>;
  close(): void;
  nextEvent(): Promise<Record<string, unknown> | null>;
  on(event: string, handler: (payload: any) => void): this;
  state: string;
  setCommands(commands: Command[]): Promise<void>;
  send(channelId: Id, text: string | OutgoingMessage): Promise<{ skipped: string[] }>;
  reply(message: Message, text: string | OutgoingMessage): Promise<{ skipped: string[] }>;
  respond(command: CommandInvocation, text: string | OutgoingMessage): Promise<{ skipped: string[] }>;
  trustUserKey(userId: Id): void;
  fetchHistory(channelId: Id, before?: Id): Promise<{ channelId: Id; messages: Message[]; hasMore: boolean }>;
  sendRaw(protocolJson: string | Record<string, unknown>): Promise<void>;
}

export class Bot {
  client: Client;
  me: Client['me'];
  static login(options?: Partial<ConnectOptions>): Promise<Bot>;
  on(event: string, handler: (payload: any) => void): this;
  command(name: string, description: string, handler: (command: CommandInvocation) => unknown, options?: CommandOption[]): this;
  start(): Promise<this>;
  close(): void;
}

export class Identity {
  static generate(): Identity;
}
