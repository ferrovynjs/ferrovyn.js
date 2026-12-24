import { idStr } from './ids.js';

class InteractionOptions {
  constructor(args) {
    this.args = args ?? {};
  }

  getString(name) {
    const value = this.args[name];
    return typeof value === 'string' ? value : undefined;
  }

  getInteger(name) {
    const value = this.args[name];
    if (typeof value === 'number' && Number.isInteger(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isInteger(Number(value))) return Number(value);
    return undefined;
  }

  getBoolean(name) {
    const value = this.args[name];
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return ['true', 'yes', '1'].includes(value);
    return undefined;
  }

  getUser(name) {
    const value = this.args[name];
    if (value == null || value === '') return undefined;
    return idStr(value);
  }
}

export class CommandInteraction {
  constructor(client, fields) {
    this.client = client;
    this.commandName = fields.commandName;
    this.user = fields.user;
    this.channel = fields.channel;
    this.server = fields.server;
    this.messageId = fields.messageId;
    this.options = new InteractionOptions(fields.args);
  }

  reply(outgoing) {
    const body = typeof outgoing === 'string' ? { text: outgoing } : { ...(outgoing ?? {}) };
    body.replyTo = { id: this.messageId, author: this.user.id };
    return this.channel.send(body);
  }
}
