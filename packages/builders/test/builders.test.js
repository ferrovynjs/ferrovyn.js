import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../../../index.js';
import { startMockGateway } from '../../../test/helpers/mock-gateway.js';
import { CommandBuilder, EmbedBuilder } from '../index.js';

const plain = (value) => JSON.parse(JSON.stringify(value));

describe('CommandBuilder', () => {
  test('builds a command with every kind of option', () => {
    const command = new CommandBuilder()
      .setName('play')
      .setDescription('Play a song')
      .addStringOption('song', 'Part of the file name', { required: true })
      .addIntegerOption('volume', 'From 1 to 100')
      .addBooleanOption('loop', 'Play it again')
      .addUserOption('for', 'Who asked');
    assert.deepEqual(plain(command), {
      name: 'play',
      description: 'Play a song',
      options: [
        { name: 'song', description: 'Part of the file name', kind: 'string', required: true },
        { name: 'volume', description: 'From 1 to 100', kind: 'integer', required: false },
        { name: 'loop', description: 'Play it again', kind: 'boolean', required: false },
        { name: 'for', description: 'Who asked', kind: 'user', required: false },
      ],
    });
  });

  test('refuses names the server refuses', () => {
    for (const name of ['', 'Play', 'two words', 'a'.repeat(33), 'é', 5, undefined, null]) {
      assert.throws(() => new CommandBuilder().setName(name), /name/);
      assert.throws(() => new CommandBuilder().addStringOption(name, 'x'), /name/);
    }
    assert.equal(new CommandBuilder().setName('a'.repeat(32)).name.length, 32);
    assert.equal(new CommandBuilder().setName('my_cmd-2').name, 'my_cmd-2');
  });

  test('refuses descriptions that would be cut off or are not text', () => {
    for (const text of ['x'.repeat(101), 5, null]) {
      assert.throws(() => new CommandBuilder().setDescription(text), /description/);
      assert.throws(() => new CommandBuilder().addUserOption('who', text), /description/);
    }
    assert.equal(new CommandBuilder().setDescription('x'.repeat(100)).description.length, 100);
  });

  test('refuses a repeated option and an eleventh one', () => {
    const command = new CommandBuilder().addStringOption('a0', 'x');
    assert.throws(() => command.addUserOption('a0', 'x'), /already/);
    for (let i = 1; i < 10; i += 1) command.addStringOption(`a${i}`, 'x');
    assert.throws(() => command.addStringOption('a10', 'x'), /10 options/);
    assert.equal(command.options.length, 10);
  });
});

describe('EmbedBuilder', () => {
  test('builds an embed, and leaves out what was not set', () => {
    const embed = new EmbedBuilder()
      .setTitle('Now playing')
      .setDescription('A song')
      .setUrl('https://ferrovyn.com/song')
      .setColor('#3F86f2')
      .addField('Length', '3:20', { inline: true })
      .addField('Asked by', 'Alice')
      .setFooter('Music bot');
    assert.deepEqual(plain(embed), {
      title: 'Now playing',
      description: 'A song',
      url: 'https://ferrovyn.com/song',
      color: '#3f86f2',
      fields: [
        { name: 'Length', value: '3:20', inline: true },
        { name: 'Asked by', value: 'Alice', inline: false },
      ],
      footer: 'Music bot',
    });
    assert.deepEqual(plain(new EmbedBuilder().setTitle('Hi')), { title: 'Hi' });
  });

  test('takes a color as a number', () => {
    assert.equal(new EmbedBuilder().setColor(0x3f86f2).color, '#3f86f2');
    assert.equal(new EmbedBuilder().setColor(0x0000ff).color, '#0000ff');
    assert.equal(new EmbedBuilder().setColor(0).color, '#000000');
  });

  test('refuses colors, links and text the app would not show', () => {
    for (const color of ['red', '#fff', '3f86f2', '#3f86f2ff', -1, 0x1000000, 1.5, NaN, null]) {
      assert.throws(() => new EmbedBuilder().setColor(color), /color/);
    }
    for (const url of ['ferrovyn.com', 'javascript:alert(1)', 'file:///etc/passwd', '', null]) {
      assert.throws(() => new EmbedBuilder().setUrl(url), /url/);
    }
    assert.throws(() => new EmbedBuilder().setTitle(5), /title/);
    assert.throws(() => new EmbedBuilder().setDescription({}), /description/);
    assert.throws(() => new EmbedBuilder().setFooter({ text: 'x' }), /footer/);
    assert.throws(() => new EmbedBuilder().addField('Votes', 5), /value/);
    assert.throws(() => new EmbedBuilder().addField(5, 'x'), /name/);
  });
});

test('ferrovyn.js takes both without converting them', async () => {
  const gw = await startMockGateway();
  const client = new Client({
    keysPath: join(mkdtempSync(join(tmpdir(), 'ferrovyn-bot-')), 'bot-keys.json'),
    url: gw.url,
    reconnect: false,
  });
  try {
    await client.login(gw.token);
    await client.application.commands.set([
      new CommandBuilder().setName('ping').setDescription('Check the bot').addStringOption('text', 'Say this'),
    ]);
    const embed = new EmbedBuilder().setTitle('Pong').setColor(0x3f86f2).addField('a', 'b');
    const sent = await client.servers.get('9').channels[0].send({ embeds: [embed] });
    assert.deepEqual(sent.embeds, [{ title: 'Pong', color: '#3f86f2', fields: [{ name: 'a', value: 'b', inline: false }] }]);
    assert.deepEqual(gw.commands, [{
      name: 'ping',
      description: 'Check the bot',
      options: [{ name: 'text', description: 'Say this', kind: 'string', required: false }],
    }]);
  } finally {
    client.destroy();
    await gw.close();
  }
});
