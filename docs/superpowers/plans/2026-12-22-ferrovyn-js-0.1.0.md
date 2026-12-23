# ferrovyn.js 0.1.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 0.0.2 JavaScript API with the approved discord.js-shaped 0.1.0 client, including edit, delete, react, typing, and bot activity methods.

**Architecture:** Keep the current gateway, encryption, key file, and rate limit. Replace the public classes and events. `Client` connects with `login`, messages are objects, and slash commands arrive as interactions. The mock gateway gains the frames the new methods send and echo.

**Tech Stack:** Node.js 18+, ESM, `node:test`, existing Noble crypto packages, `ws`.

**Spec:** `docs/superpowers/specs/2026-12-22-ferrovyn-js-0.1.0-design.md`

## Global Constraints

- Work in `D:\DevelopmentStuff\Ferrovyn\ferrovyn.js\ferrovyn.js` on branch `dev/api`, from `main` at `690d8c0`.
- Node.js 18 or newer. Package stays ESM.
- Servers stay servers. Message text stays `message.text`.
- `new Client({ keysPath })` takes no intents. `intents` or `presence` throw.
- Token, key file contents, and `http_token` stay out of logs, errors, events, and inspect output.
- Ids stay decimal strings.
- Bot send rate stays bursts of 5, then 1 per second. Edit and react use that limit.
- `send`, `reply`, and `edit` wait up to 15 seconds for the server echo.
- Keep at most the latest 1000 decrypted messages.
- `Bot` is not exported.
- Do not commit unless the user asks. Skip commit steps until then.
- Files must be saved as UTF-8.

## Review Focus

- `new Client({ keysPath, intents: [] })` throws and does not connect. Task 1 tests this.
- `login()` with a bad token rejects, and the error text does not contain the token. Task 1 tests this.
- `message.edit` on a message the bot did not send fails before sending. Task 3 tests this.
- A delete for a message the bot never decrypted still emits `messageDelete` with `id` and `channelId`, and empty `text`. Task 3 tests this.
- `setActivity('Ferrovyn', { type: 'Streaming' })` without an `https://` URL throws before sending. Task 5 tests this.

## File Structure

- Modify: `src/client.js` — connection, events, send echo, message actions
- Create: `src/message.js` — `Message`, `Channel`, reaction helpers
- Create: `src/interaction.js` — command interaction and option getters
- Modify: `src/session.js` — server cache used by `client.servers`
- Modify: `index.js`, `index.d.ts` — new exports, drop `Bot`
- Delete: `src/bot.js`
- Modify: `test/helpers/mock-gateway.js` — echo edits, deletes, reactions, typing, activity
- Modify: `test/client.test.js`, `test/bot.test.js`
- Modify: `examples/ping-bot.js`, `examples/ping-bot.ts`, `README.md`

---

### Task 1: Client login

**Files:**
- Modify: `src/client.js`
- Modify: `src/config.js`
- Modify: `index.js`
- Modify: `index.d.ts`
- Modify: `test/client.test.js`
- Test: `test/client.test.js`

**Interfaces:**
- Consumes: existing `parseConfig`, key loading, handshake
- Produces: `new Client(options)`, `client.login(token?)`, `client.user`, `client.destroy()`, `ready`

- [ ] **Step 1: Write the failing tests**

```js
test('rejects intents and presence', () => {
  assert.throws(() => new Client({ keysPath: keysPath(), intents: [] }), /intents/);
  assert.throws(() => new Client({ keysPath: keysPath(), presence: {} }), /presence/);
});

test('login resolves with the bot user and hides the token', async () => {
  const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
  await client.login(gw.token);
  assert.equal(client.user.username, 'pingbot');
  assert.equal(`${client}${JSON.stringify(client)}`.includes(gw.token), false);
  client.destroy();
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/client.test.js`
Expected: FAIL because `new Client` and `login` are not the public API yet.

- [ ] **Step 3: Implement login**

`Client` constructor stores options and does not connect. `login(token)` uses the existing handshake and resolves when ready. Emit `ready` with the client. `destroy()` closes the socket. A bad token rejects with a redacted error. Keep `Client.connect` unexported.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/client.test.js`
Expected: the new login tests PASS. Older tests in that file may still expect `Client.connect` until Task 2 updates them.

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 2: Messages, replies, and history

**Files:**
- Create: `src/message.js`
- Modify: `src/client.js`
- Modify: `test/helpers/mock-gateway.js`
- Modify: `test/client.test.js`

**Interfaces:**
- Consumes: `client.login`, session seal/open
- Produces: `Message` with `text`, `reply`, `channel.send`; `channel.messages.fetch`; `messageCreate`; `client.servers`; events `serverCreate`, `serverMemberAdd`, `serverMemberRemove`. `sendRaw`, `nextEvent`, `trustUserKey`, and `securityAlert` stay available.

- [ ] **Step 1: Write the failing test**

```js
test('messageCreate reply resolves to the sent message', async () => {
  const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
  await client.login(gw.token);
  const incoming = new Promise((resolve) => client.on('messageCreate', resolve));
  await gw.sendFromPerson(gw.person.seal(1001, 'msg:42', Buffer.from(JSON.stringify({ text: 'hello bot', ts: Date.now() })), gw.recipients()));
  const message = await incoming;
  assert.equal(message.text, 'hello bot');
  const sent = await message.reply('hi alice');
  assert.equal(sent.text, 'hi alice');
  assert.equal(typeof sent.id, 'string');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/client.test.js`
Expected: FAIL with `messageCreate` not emitted.

- [ ] **Step 3: Implement messages**

Decrypt incoming messages into `Message` objects. Emit `messageCreate`. Fill `client.servers` from `auth_ok` and later server frames. Emit `serverCreate`, `serverMemberAdd`, and `serverMemberRemove`. Keep `sendRaw`, `nextEvent`, `trustUserKey`, and `securityAlert`. `channel.send` and `message.reply` send the encrypted message, wait up to 15 seconds for the echoed stored message, and resolve to the bot's `Message`. Include `skipped` on that message. Do not emit `messageCreate` for the bot's own echo unless `receiveOwnMessages` is on. `channel.messages.fetch({ before })` wraps history.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/client.test.js`
Expected: PASS for the reply test.

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 3: Edit, delete, react, and typing

**Files:**
- Modify: `src/message.js`
- Modify: `src/client.js`
- Modify: `test/helpers/mock-gateway.js`
- Modify: `test/client.test.js`

**Interfaces:**
- Consumes: `Message`, message cache of 1000
- Produces: `message.edit`, `message.delete`, `message.react`, `message.reactions`, `channel.sendTyping`, events `messageUpdate`, `messageDelete`, `messageReactionAdd`, `messageReactionRemove`, `typingStart`

- [ ] **Step 1: Write the failing tests**

```js
test('edit delete react and typing', async () => { /* bot edits its own message, reacts, removes the reaction, sends typing, and deletes; listeners see the five events */ });
test('edit of someone elses message fails locally', async () => { /* message.edit throws and the gateway receives no edit_message */ });
test('delete of an unseen message still emits ids', async () => { /* messageDelete carries id and channelId, text is '' */ });
```

Extend the mock gateway to accept `edit_message`, `delete_message`, `react`, and `typing`, and to broadcast `message_updated`, `message_deleted`, `reaction_update`, and `typing`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/client.test.js`
Expected: FAIL because `edit` is not a function.

- [ ] **Step 3: Implement the actions**

`edit` refuses a message whose author is not the bot, seals a new envelope, waits for `message_updated`, and resolves to the updated message. `delete` sends `delete_message`. `react(emoji)` sends `react` with `add: true`. `message.reactions` exposes current reactions; `users.remove()` sends `add: false`. `sendTyping` sends `typing`. Cache decrypted messages, cap 1000, drop on delete.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/client.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 4: Slash commands

**Files:**
- Create: `src/interaction.js`
- Modify: `src/client.js`
- Modify: `test/client.test.js`
- Modify: `test/bot.test.js`

**Interfaces:**
- Consumes: existing command validation and encrypted command messages
- Produces: `client.application.commands.set(commands)`, `interactionCreate`, `interaction.reply`, option getters

- [ ] **Step 1: Write the failing test**

```js
test('interaction reply answers ping', async () => {
  const client = new Client({ keysPath: keysPath(), url: gw.url, reconnect: false });
  await client.login(gw.token);
  await client.application.commands.set([{ name: 'ping', description: 'Check that the bot is alive' }]);
  const answered = new Promise((resolve) => client.on('interactionCreate', async (interaction) => {
    assert.equal(interaction.commandName, 'ping');
    const sent = await interaction.reply('pong');
    resolve(sent.text);
  }));
  // send a person command message the same way test/bot.test.js does today
  assert.equal(await answered, 'pong');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/client.test.js`
Expected: FAIL because `application` is undefined.

- [ ] **Step 3: Implement interactions**

`application.commands.set` validates and sends `set_commands`. A command message emits `interactionCreate` and does not also emit `messageCreate`. `interaction.reply` quotes the command message. Option getters read `string`, `integer`, `boolean`, and `user`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/client.test.js test/bot.test.js`
Expected: PASS after `bot.test.js` is rewritten to the new API or removed because `Bot` is gone.

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 5: Status and activity

**Files:**
- Modify: `src/client.js`
- Modify: `index.js`
- Modify: `index.d.ts`
- Modify: `test/helpers/mock-gateway.js`
- Modify: `test/client.test.js`

**Interfaces:**
- Consumes: `client.user`
- Produces: `ActivityType`, `client.user.setStatus`, `client.user.setActivity`

- [ ] **Step 1: Write the failing tests**

```js
test('setActivity sends playing and rejects bad streaming', async () => {
  await client.user.setActivity('Ferrovyn', { type: ActivityType.Playing });
  assert.equal(gw.lastActivity().name, 'Ferrovyn');
  await assert.rejects(() => client.user.setActivity('Live', { type: ActivityType.Streaming }), /https/);
  await client.user.setActivity(null);
});
```

The mock gateway records `set_status` and `set_activity`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/client.test.js`
Expected: FAIL because `setActivity` is not a function.

- [ ] **Step 3: Implement presence methods**

`setStatus` sends `set_status`. `setActivity(name, options)` sends `set_activity` with the bot's name, type, optional state, and https URL for Streaming. `setActivity(null)` clears it. Export `ActivityType`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/client.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 6: Example, README, and full suite

**Files:**
- Modify: `examples/ping-bot.js`
- Modify: `examples/ping-bot.ts`
- Modify: `README.md`
- Modify: `index.js`
- Modify: `index.d.ts`
- Delete: `src/bot.js`
- Modify: `package.json` version stays unchanged until a release is requested

**Interfaces:**
- Consumes: the 0.1.0 public API from Tasks 1-5
- Produces: README and example that a new bot can run

- [ ] **Step 1: Rewrite the example and README**

The example uses `new Client`, `login`, `messageCreate`, `interactionCreate`, and `setActivity('Ferrovyn', { type: ActivityType.Playing })`. The README shows the same startup, says the key file is still required, and says there are no intents.

- [ ] **Step 2: Run the full suite**

Run: `npm test`
Expected: PASS, with the live server test skipped when no server is available.

- [ ] **Step 3: Commit**

Skip unless the user asks to commit.
