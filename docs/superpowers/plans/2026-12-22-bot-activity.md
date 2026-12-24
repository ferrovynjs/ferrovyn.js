# Bot Activity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a Ferrovyn bot set Playing, Streaming, Listening, Watching, Custom, or Competing, and show that activity only on the bot's profile.

**Architecture:** Protocol and server changes land on `Ferrovyn/ferrovyn-web` branch `dev/api`. A bot may send `set_activity` without Rich Presence turned on. The server keeps the bot's chosen name, fills in the bot's application id, and delivers the activity to every signed-in person for the profile card. Person Rich Presence stays unchanged. The app UI shows the new kinds on the profile and hides bot activity in member, DM, and friends lists.

**Tech Stack:** Rust (`ferrovyn-proto`, `ferrovyn-server`), existing server integration tests, vanilla JS app UI.

**Spec:** `docs/superpowers/specs/2026-12-22-ferrovyn-js-0.1.0-design.md` in the ferrovyn.js repo. The server work uses the "Server: bot activity" section and the ferrovyn-web tests listed there.

## Global Constraints

- Work in `D:\DevelopmentStuff\Ferrovyn\ferrovyn-web` on branch `dev/api`, created from `staging` at `dc8d656`. The local checkout may currently be on `release-hardening`; do not commit this work there.
- Activity types: Playing, Streaming, Listening, Watching, Custom, Competing.
- Streaming requires an `https://` URL that passes `rich_presence::https_url_ok`.
- A bot can set an activity as soon as the bot exists. Rich Presence does not need to be turned on.
- A bot's activity keeps the name the bot sent, after the existing activity text cleaning.
- `app_id` on a bot activity is the bot's application id, filled in by the server.
- A signed-in person can see every bot's current activity, and only on that bot's profile card.
- Member lists, the DM list, and the friends list do not show bot activity.
- The profile hides the activity when the bot is invisible, offline, or disconnected.
- Person accounts keep the current Rich Presence rules.
- Bot `set_activity_privacy` stays refused.
- Do not commit unless the user asks. The commit steps below are the plan's record of each finished task; skip them until the user asks for commits.

## Review Focus

- A bot sends Streaming with `http://` or no URL: the server refuses it and the previous activity stays. Task 2 tests this.
- A bot sends a name longer than 128 characters or with a bidi override: the stored name is the cleaned name, not the raw string. Task 2 tests this.
- A person client sends `set_activity` with a free name: the shown name is still the application name. Task 3 tests this.
- A bot sets activity, then disconnects: a person who opens the profile no longer sees it. Task 3 tests this.
- The app receives a bot activity while a member list is open: the member row stays unchanged, and the profile card shows the activity. Task 4 tests this with the UI helper, or with a small node-free assertion if the UI has no unit runner: the profile renderer uses bot activity and `activitySub` returns null for a bot user.

## File Structure

- Modify: `crates/proto/src/lib.rs` — `ActivityKind`, `Activity.url`, `rich_presence::validate`
- Modify: `crates/server/src/bots.rs` — allow `SetActivity` for bots
- Modify: `crates/server/src/activity.rs` — bot validation, audience, AuthOk list
- Modify: `crates/server/src/lib.rs` — person AuthOk includes bot activities
- Create: `crates/server/tests/bot_activity.rs` — bot activity integration tests
- Modify: `crates/server/tests/rich_presence.rs` — person name rule still holds
- Modify: `client/ui/js/activity.js` — labels and profile-only bot display
- Modify: `docs/rich-presence.md` — bots may set an activity

---

### Task 1: Failing bot activity tests

**Files:**
- Create: `crates/server/tests/bot_activity.rs`
- Test: `crates/server/tests/bot_activity.rs`

**Interfaces:**
- Consumes: existing test server helpers, copied in the same style as `crates/server/tests/rich_presence.rs` and bot login from `crates/server/tests/v3.rs`
- Produces: failing tests named below

- [ ] **Step 1: Write the failing tests**

Create `crates/server/tests/bot_activity.rs` with a fresh database, one person `alice`, and a bot created by `CreateBot` and logged in with the returned token. Tests:

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bot_can_set_playing_without_rich_presence() { /* alice receives Activity with name "Ferrovyn", type playing, even though the app has rich_presence false */ }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stranger_receives_bot_activity_for_profile() { /* bob, who shares no server with the bot, receives the same Activity */ }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bot_activity_privacy_is_refused() { /* bot set_activity_privacy returns "Bots can't do that" */ }
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p ferrovyn-server --test bot_activity -- --nocapture`
Expected: FAIL because bots cannot set activity yet.

- [ ] **Step 3: Commit**

Skip unless the user asks to commit.

### Task 2: Protocol kinds and Streaming URL

**Files:**
- Modify: `crates/proto/src/lib.rs`
- Test: `crates/server/tests/bot_activity.rs`

**Interfaces:**
- Consumes: `Activity`, `ActivityKind`, `rich_presence::validate`, `rich_presence::https_url_ok`
- Produces: `ActivityKind::Streaming`, `ActivityKind::Custom`, `Activity.url: Option<String>`

- [ ] **Step 1: Write the failing tests**

Add to `bot_activity.rs`:

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn streaming_requires_https_url() { /* missing url and http:// are refused; https://stream.example.com/live is stored */ }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn custom_and_existing_kinds_round_trip() { /* Custom, Playing, Listening, Watching, Competing each come back with the bot's name */ }

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bot_activity_name_is_cleaned() { /* a 200-character name with a bidi override is stored cleaned and at most 128 characters */ }
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p ferrovyn-server --test bot_activity streaming_requires_https_url -- --nocapture`
Expected: FAIL because `Streaming` and `url` do not exist yet.

- [ ] **Step 3: Add the protocol fields**

In `crates/proto/src/lib.rs`, add `Streaming` and `Custom` to `ActivityKind`. Add `#[serde(default, skip_serializing_if = "Option::is_none")] pub url: Option<String>` to `Activity`. In `rich_presence::validate`, keep clearing the name for person and game activities. Add `rich_presence::validate_bot(a: Activity, app_id: String, now: i64) -> Result<Activity, String>` that keeps `clean(&a.name, MAX_TEXT)`, sets `app_id` to the bot's application id, accepts the six kinds, and for Streaming requires `url` to pass `https_url_ok`. Non-streaming activities drop `url`.

- [ ] **Step 4: Run the protocol unit tests**

Run: `cargo test -p ferrovyn-proto rich_presence`
Expected: PASS for existing validation tests. The server tests in Task 2 still fail until Task 3.

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 3: Server accepts bot activity

**Files:**
- Modify: `crates/server/src/bots.rs`
- Modify: `crates/server/src/activity.rs`
- Modify: `crates/server/src/lib.rs`
- Modify: `crates/server/tests/rich_presence.rs`
- Test: `crates/server/tests/bot_activity.rs`

**Interfaces:**
- Consumes: `rich_presence::validate_bot`, `App::is_bot`
- Produces: bot `set_activity` accepted; `activities_for` includes current bot activities for a person viewer; live `Activity` frames for a bot go to every connected person

- [ ] **Step 1: Write the remaining failing tests**

Add:

```rust
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bot_disconnect_clears_activity() { /* after the bot closes, alice receives Activity { activity: None } */ }
```

In `rich_presence.rs`, keep or add an assertion that a person `set_activity` still shows the application name, not the free name the client sent.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p ferrovyn-server --test bot_activity -- --nocapture`
Expected: FAIL on the tests that need the server change.

- [ ] **Step 3: Implement the server path**

Remove `ClientMsg::SetActivity` from `bot_may`. Leave `SetActivityPrivacy` refused.

In `handle_activity`, when `self.is_bot(uid)`:
- skip the application Rich Presence lookup and the sharing check
- validate with `validate_bot`, using the bot's application public id
- store visibility as everyone, but do not use the person audience

Delivery decision for the spec's profile rule: include every currently shown bot activity in a person's `AuthOk.activities`, and send a bot `Activity` frame to every connected person. Do not send bot activity frames to bots. `activities_for` for a person appends current bot activities to the existing contact activities.

Clear a bot activity when its connection closes, using the existing clear path, and notify the same person audience.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p ferrovyn-server --test bot_activity -- --nocapture`
Expected: PASS

Run: `cargo test -p ferrovyn-server --test rich_presence -- --nocapture`
Expected: PASS

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.

### Task 4: Profile-only UI and docs

**Files:**
- Modify: `client/ui/js/activity.js`
- Modify: `docs/rich-presence.md`

**Interfaces:**
- Consumes: activity objects with `type` of `playing`, `streaming`, `listening`, `watching`, `custom`, or `competing`, optional `url`, and the user id
- Produces: profile labels for all six kinds; `activitySub` returns null when the user is a bot

- [ ] **Step 1: Write the failing check**

If the UI has no test runner, add a short assertion script only if one already exists for UI helpers. Otherwise record the expected behavior in the task and verify by reading the functions after the edit:
- `VERB.streaming` is `Streaming`
- `VERB.custom` is empty, and the custom line is the activity name
- `activitySub(botId)` returns null
- `activityCard(botId)` still renders the activity

- [ ] **Step 2: Update the UI**

In `client/ui/js/activity.js`, add the two kinds to `VERB` and `HEAD`. For Custom, the profile card shows the name as the custom line. For Streaming, the card shows the name and the URL is available as the stream link. Change `activitySub` so it returns null when the user id belongs to a bot, using the existing user cache. Leave person subtitles unchanged.

- [ ] **Step 3: Update the docs**

In `docs/rich-presence.md`, state that a bot may set one activity, Rich Presence does not need to be on, the six kinds are allowed, Streaming needs an https URL, and people see a bot activity only on the bot's profile.

- [ ] **Step 4: Re-run server tests**

Run: `cargo test -p ferrovyn-server --test bot_activity --test rich_presence`
Expected: PASS

- [ ] **Step 5: Commit**

Skip unless the user asks to commit.
