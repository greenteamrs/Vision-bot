'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiscordMemberCache } = require('./discord-member-cache');

function guildWith(fetch) {
  return { id: 'guild-1', members: { fetch } };
}

function member(id, username, { bot = false } = {}) {
  return {
    id,
    user: { username, bot },
    displayName: username,
  };
}

test('reopening the picker reuses the member list instead of fetching the whole server again', async () => {
  let fetches = 0;
  const guild = guildWith(async () => {
    fetches++;
    return new Map([
      ['2', member('2', 'zeta')],
      ['1', member('1', 'alpha')],
      ['3', member('3', 'bot', { bot: true })],
    ]);
  });
  const cache = createDiscordMemberCache();

  const first = await cache.get(guild);
  const second = await cache.get(guild);

  assert.deepEqual(second, first);
  assert.deepEqual(first.map(choice => choice.username), ['alpha', 'zeta']);
  assert.equal(fetches, 1);
});

test('an expired cached list is returned immediately and retained after a refresh failure', async () => {
  let currentTime = 0;
  let fetches = 0;
  const guild = guildWith(async () => {
    fetches++;
    if (fetches > 1) throw new Error('Discord temporarily unavailable');
    return new Map([['1', member('1', 'alpha')]]);
  });
  const cache = createDiscordMemberCache({
    ttlMs: 10,
    retryDelayMs: 100,
    now: () => currentTime,
  });

  const first = await cache.get(guild);
  currentTime = 11;
  const stale = await cache.get(guild);
  await new Promise(resolve => setImmediate(resolve));
  const afterFailure = await cache.get(guild);

  assert.deepEqual(stale, first);
  assert.deepEqual(afterFailure, first);
  assert.equal(fetches, 2);
});

test('concurrent first opens share one Discord member fetch', async () => {
  let fetches = 0;
  const guild = guildWith(async () => {
    fetches++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return new Map([['1', member('1', 'alpha')]]);
  });
  const cache = createDiscordMemberCache();

  const [first, second] = await Promise.all([cache.get(guild), cache.get(guild)]);

  assert.deepEqual(first, second);
  assert.equal(fetches, 1);
});

test('manual refresh replaces the cached Discord roles with a fresh snapshot', async () => {
  let fetches = 0;
  const guild = guildWith(async () => {
    fetches++;
    const role = fetches === 1 ? '12345678901234567' : '23456789012345678';
    return new Map([['1', {
      ...member('1', 'alpha'),
      roles: { cache: { map: callback => [{ id: role }].map(callback) } },
    }]]);
  });
  const cache = createDiscordMemberCache();

  await cache.get(guild);
  const refreshed = await cache.refresh(guild);

  assert.equal(refreshed.members[0].roleIds[0], '23456789012345678');
  assert.equal(fetches, 2);
});
