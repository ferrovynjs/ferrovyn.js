const NAME = /^[a-z0-9_-]{1,32}$/;
const DESCRIPTION_MAX = 100;
const OPTIONS_MAX = 10;

function text(value, what) {
  if (typeof value !== 'string') throw new TypeError(`${what} must be text`);
  return value;
}

function commandName(value, what) {
  if (typeof value !== 'string' || !NAME.test(value)) {
    throw new TypeError(`${what} must be 1 to 32 characters: a-z, 0-9, _ or -`);
  }
  return value;
}

function commandDescription(value) {
  if ([...text(value, 'The description')].length > DESCRIPTION_MAX) {
    throw new RangeError(`The description can have up to ${DESCRIPTION_MAX} characters`);
  }
  return value;
}

/** Builds a slash command. The result has the fields `commands.set` takes. */
export class CommandBuilder {
  name = '';
  description = '';
  options = [];

  setName(name) {
    this.name = commandName(name, 'The command name');
    return this;
  }

  setDescription(description) {
    this.description = commandDescription(description);
    return this;
  }

  addStringOption(name, description, settings) {
    return this.#addOption('string', name, description, settings);
  }

  addIntegerOption(name, description, settings) {
    return this.#addOption('integer', name, description, settings);
  }

  addBooleanOption(name, description, settings) {
    return this.#addOption('boolean', name, description, settings);
  }

  addUserOption(name, description, settings) {
    return this.#addOption('user', name, description, settings);
  }

  #addOption(kind, name, description, { required = false } = {}) {
    commandName(name, 'The option name');
    if (this.options.some((option) => option.name === name)) throw new TypeError(`There is already an option named ${name}`);
    if (this.options.length >= OPTIONS_MAX) throw new RangeError(`A command can have up to ${OPTIONS_MAX} options`);
    this.options.push({ name, description: commandDescription(description), kind, required: Boolean(required) });
    return this;
  }
}

/** Builds an embed. The result has the fields a message's `embeds` takes. */
export class EmbedBuilder {
  setTitle(title) {
    this.title = text(title, 'The title');
    return this;
  }

  setDescription(description) {
    this.description = text(description, 'The description');
    return this;
  }

  /** The page the title links to. */
  setUrl(url) {
    if (!/^https?:\/\/\S+$/i.test(text(url, 'The url'))) throw new TypeError('The url must start with http:// or https://');
    this.url = url;
    return this;
  }

  /** Takes '#3f86f2' or 0x3f86f2. */
  setColor(color) {
    const hex = Number.isInteger(color) && color >= 0 && color <= 0xffffff ? `#${color.toString(16).padStart(6, '0')}` : color;
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new TypeError("The color must look like '#3f86f2' or 0x3f86f2");
    this.color = hex.toLowerCase();
    return this;
  }

  /** `inline` fields sit side by side. */
  addField(name, value, { inline = false } = {}) {
    const field = { name: text(name, 'The field name'), value: text(value, 'The field value'), inline: Boolean(inline) };
    this.fields = [...(this.fields ?? []), field];
    return this;
  }

  setFooter(footer) {
    this.footer = text(footer, 'The footer');
    return this;
  }
}
