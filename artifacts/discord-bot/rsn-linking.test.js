'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { appendRsnToUser, toDiscordMemberOption } = require('./rsn-linking');

test('linking an RSN appends it without changing the first RSN or unrelated user data', () => {
  const existing = {
    userId: 'discord-1',
    username: 'Member',
    rsName: 'Main',
    rsNames: ['Main', 'Alt One'],
    lootPoints: 123,
  };
  const update = appendRsnToUser(existing, 'Alt Two');
  assert.deepEqual(update, {
    changed: true,
    rsName: 'Main',
    rsNames: ['Main', 'Alt One', 'Alt Two'],
  });
  assert.equal(existing.lootPoints, 123);
  assert.deepEqual(existing.rsNames, ['Main', 'Alt One']);
});

test('legacy user records retain their single RSN as the first saved identity', () => {
  assert.deepEqual(appendRsnToUser({ rsName: 'Original' }, 'New Account'), {
    changed: true,
    rsName: 'Original',
    rsNames: ['Original', 'New Account'],
  });
});

test('linking rejects duplicate names without appending a second copy', () => {
  assert.deepEqual(appendRsnToUser({ rsName: 'Main', rsNames: ['Main', 'Alt'] }, 'alt'), {
    changed: false,
    rsName: 'Main',
    rsNames: ['Main', 'Alt'],
  });
});

test('new member rows initialize the chosen RSN as the first account', () => {
  assert.deepEqual(appendRsnToUser({}, 'First RSN'), {
    changed: true,
    rsName: 'First RSN',
    rsNames: ['First RSN'],
  });
});

test('Discord choices use the current username and server display name', () => {
  assert.deepEqual(toDiscordMemberOption({
    id: '123',
    user: { username: 'discord_name', globalName: 'Global Name' },
    displayName: 'Server Nickname',
  }), {
    id: '123',
    username: 'discord_name',
    displayName: 'Server Nickname',
  });
});
