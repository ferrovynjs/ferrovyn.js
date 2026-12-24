export interface CommandOption {
  name: string;
  description: string;
  kind: 'string' | 'integer' | 'boolean' | 'user';
  required: boolean;
}

export interface OptionSettings {
  /** False unless set. */
  required?: boolean;
}

/** Builds a slash command for `client.application.commands.set([...])`. */
export class CommandBuilder {
  name: string;
  description: string;
  options: CommandOption[];
  /** 1 to 32 characters: a-z, 0-9, _ or -. */
  setName(name: string): this;
  /** Up to 100 characters. */
  setDescription(description: string): this;
  addStringOption(name: string, description: string, settings?: OptionSettings): this;
  addIntegerOption(name: string, description: string, settings?: OptionSettings): this;
  addBooleanOption(name: string, description: string, settings?: OptionSettings): this;
  addUserOption(name: string, description: string, settings?: OptionSettings): this;
}

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

/** Builds an embed for a message's `embeds`. */
export class EmbedBuilder {
  title?: string;
  description?: string;
  url?: string;
  color?: string;
  fields?: EmbedField[];
  footer?: string;
  setTitle(title: string): this;
  setDescription(description: string): this;
  /** The page the title links to: http or https. */
  setUrl(url: string): this;
  /** '#3f86f2' or 0x3f86f2. */
  setColor(color: string | number): this;
  /** `inline` fields sit side by side. */
  addField(name: string, value: string, settings?: { inline?: boolean }): this;
  setFooter(footer: string): this;
}
