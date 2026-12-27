'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildUnlinkedWomUsers,
  filterUsersToWomGroup,
  fetchWomMemberships,
  isPrimaryRsn,
} = require('./wom-members');

test('first saved RSN is the authoritative Wise Old Man identity', () => {
  const user = { rsName: 'Current Alt', rsNames: ['Original Main', 'Current Alt'] };
  assert.equal(isPrimaryRsn(user, 'original main'), true);
  assert.equal(isPrimaryRsn(user, 'Current Alt'), false);
});

test('unlinked WOM members appear once and linked alternate RSNs stay linked', () => {
  const users = [
    { userId: 'discord-1', rsName: 'Alt Account', rsNames: ['Main Account', 'Alt Account'] },
  ];
  const memberships = [
    { player: { username: 'main account' }, role: 'Member' },
    { player: { username: 'Alt Account' }, role: 'Guest' },
    { player: { username: 'Unlinked Player' }, role: { name: 'Veteran' } },
    { player: { username: 'unlinked player' }, role: 'Other' },
  ];
  const result = buildUnlinkedWomUsers(memberships, users);

  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    _id: 'unlinked:unlinked player',
    userId: '',
    username: '',
    rsName: 'Unlinked Player',
    rsNames: ['Unlinked Player'],
    womRank: 'Veteran',
    isUnlinkedRsn: true,
    level: 0,
    xp: 0,
    lootPoints: 0,
  });
});

test('Vision filter keeps a linked Discord user when any saved RSN is a WOM member', () => {
  const users = [
    { userId: 'member', rsNames: ['Old Account', 'Clan Main'] },
    { userId: 'past-member', rsNames: ['Retired Account'] },
    { userId: 'no-rsn' },
  ];
  const memberships = [{ player: { username: 'clan main' } }];
  assert.deepEqual(
    filterUsersToWomGroup(users, memberships).map(user => user.userId),
    ['member'],
  );
});

test('WOM member fetch supports memberships and group-detail response formats', async () => {
  const direct = await fetchWomMemberships('123', async () => ({
    ok: true,
    json: async () => ({ memberships: [{ player: { username: 'Direct' } }] }),
  }));
  assert.equal(direct.memberships[0].player.username, 'Direct');

  let calls = 0;
  const fallback = await fetchWomMemberships('123', async () => {
    calls++;
    return calls === 1
      ? { ok: false, status: 500 }
      : { ok: true, json: async () => ({ members: [{ player: { username: 'Fallback' } }] }) };
  });
  assert.equal(fallback.memberships[0].player.username, 'Fallback');
});
