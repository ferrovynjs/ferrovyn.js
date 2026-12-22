import { Client } from './client.js';

export class Bot {
  constructor(client) {
    this.client = client;
    this.commands = new Map();
    this.client.on('command', async (event) => {
      const handler = this.commands.get(event.command.name);
      if (handler) await handler(event.command);
    });
  }

  static async login(options = {}) {
    const token = options.token ?? process.env.FERROVYN_BOT_TOKEN ?? process.env.FERROVYN_TOKEN;
    const keysPath = options.keysPath ?? process.env.FERROVYN_BOT_KEYS ?? 'bot-keys.json';
    const url = options.url ?? process.env.FERROVYN_URL;
    const client = await Client.connect({ ...options, token, keysPath, url });
    return new Bot(client);
  }

  get me() {
    return this.client.me;
  }

  on(event, handler) {
    if (event === 'command') return this;
    this.client.on(event, handler);
    return this;
  }

  command(name, description, handler, options = []) {
    this.commands.set(name, handler);
    this._defs = this._defs ?? [];
    this._defs.push({ name, description, options });
    return this;
  }

  async start() {
    if (this._defs?.length) await this.client.setCommands(this._defs);
    return this;
  }

  close() {
    this.client.close();
  }
}
