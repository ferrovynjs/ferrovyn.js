import { idStr } from './ids.js';

export class Channel {
  constructor(client, id, serverId = null) {
    this.client = client;
    this.id = idStr(id);
    this.serverId = serverId == null ? null : idStr(serverId);
    this.messages = {
      fetch: (options = {}) => client.fetchHistory(this.id, options.before),
    };
  }

  get server() {
    return this.serverId == null ? null : this.client.servers.get(this.serverId) ?? null;
  }

  send(outgoing) {
    return this.client._sendAndWait(this.id, outgoing);
  }

  sendTyping() {
    return this.client._typing(this.id);
  }
}

export class Message {
  constructor(client, fields) {
    this.client = client;
    this.id = fields.id;
    this.text = fields.text;
    this.author = fields.author;
    this.channelId = fields.channelId;
    this.serverId = fields.serverId;
    this.embeds = fields.embeds ?? [];
    this.attachments = fields.attachments ?? [];
    this.replyTo = fields.replyTo ?? null;
    this.createdTimestamp = fields.createdTimestamp ?? fields.created ?? 0;
    this.editedTimestamp = fields.editedTimestamp ?? fields.edited ?? null;
    this.skipped = fields.skipped ?? [];
    this.reactions = (fields.reactions ?? []).map((reaction) => ({
      emoji: reaction.emoji,
      userIds: (reaction.users ?? reaction.userIds ?? []).map((id) => idStr(id)),
      users: {
        remove: () => client._react(this.id, reaction.emoji, false),
      },
    }));
    this.channel = new Channel(client, this.channelId, this.serverId);
    this.server = this.channel.server;
  }

  reply(outgoing) {
    const body = typeof outgoing === 'string' ? { text: outgoing } : { ...(outgoing ?? {}) };
    body.replyTo = { id: this.id, author: this.author.id };
    return this.channel.send(body);
  }

  edit(outgoing) {
    return this.client._edit(this, outgoing);
  }

  delete() {
    return this.client._delete(this);
  }

  react(emoji) {
    return this.client._react(this.id, emoji, true);
  }
}
