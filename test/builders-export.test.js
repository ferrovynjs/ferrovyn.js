import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as builders from '@ferrovynjs/builders';
import { CommandBuilder, EmbedBuilder } from '../index.js';

test('the builders can be imported from ferrovyn.js', () => {
  assert.equal(CommandBuilder, builders.CommandBuilder);
  assert.equal(EmbedBuilder, builders.EmbedBuilder);
  assert.equal(new CommandBuilder().setName('ping').setDescription('Hi').name, 'ping');
});
