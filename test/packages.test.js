import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as builders from '@ferrovynjs/builders';
import * as oauth from '@ferrovynjs/oauth';
import * as library from '../index.js';
import { errorFromServer } from '../src/errors.js';

test('the builders can be imported from ferrovyn.js', () => {
  for (const name of ['CommandBuilder', 'EmbedBuilder']) assert.equal(library[name], builders[name], name);
  assert.equal(new library.CommandBuilder().setName('ping').setDescription('Hi').name, 'ping');
});

test('the login helpers can be imported from ferrovyn.js', () => {
  for (const name of Object.keys(oauth)) {
    assert.ok(oauth[name]);
    assert.equal(library[name], oauth[name], name);
  }
});

test('every error is the same FerrovynError', () => {
  assert.ok(errorFromServer('Too many requests') instanceof library.FerrovynError);
  assert.throws(() => library.readCallback('/callback', 'state'), library.FerrovynError);
  assert.throws(() => library.verifySignature('00', '1', '', ''), library.FerrovynError);
});
