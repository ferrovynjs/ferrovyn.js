import { Client, CommandBuilder, EmbedBuilder, type Channel } from 'ferrovyn.js';
import * as builders from '@ferrovynjs/builders';

declare const client: Client;
declare const channel: Channel;

const command: builders.CommandBuilder = new CommandBuilder()
  .setName('play')
  .setDescription('Play a song')
  .addStringOption('song', 'Part of the file name', { required: true })
  .addUserOption('for', 'Who it is for');
await client.application.commands.set([command]);

const embed: builders.EmbedBuilder = new EmbedBuilder().setTitle('Hi').setColor(0x3f86f2).addField('Length', '3:20', { inline: true });
await channel.send({ embeds: [embed] });

// @ts-expect-error a name is a string
new CommandBuilder().setName(5);
// @ts-expect-error no such setting
new CommandBuilder().addStringOption('song', 'A song', { needed: true });
