'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeDiscordRoleIds, evaluateRankRoleStatus } = require('./rank-discord-roles');
const botSource = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');

const leaderId = '12345678901234567';
const visionaryId = '23456789012345678';
const ranks = [{
  name: 'Leader',
  discordRoleIds: [leaderId, visionaryId],
}];
const names = new Map([
  [leaderId, 'Leader'],
  [visionaryId, 'Visionaries'],
]);

test('normalizes selected Discord role IDs and removes duplicate selections', () => {
  assert.deepEqual(normalizeDiscordRoleIds([leaderId, ` ${leaderId} `, visionaryId]), [leaderId, visionaryId]);
  assert.throws(() => normalizeDiscordRoleIds(['not-a-role']), /valid Discord roles/);
});

test('a user matches only when they hold every role mapped to their rank', () => {
  const user = { userId: 'discord-1', womRank: 'Leader' };
  const missing = evaluateRankRoleStatus({
    user, ranks, memberRoleIds: [leaderId], memberFound: true, memberDataAvailable: true, roleNamesById: names,
  });
  assert.deepEqual(missing, {
    status: 'missing',
    rankName: 'Leader',
    expectedRoleNames: ['Leader', 'Visionaries'],
    missingRoleNames: ['Visionaries'],
  });

  const matching = evaluateRankRoleStatus({
    user, ranks, memberRoleIds: [leaderId, visionaryId], memberFound: true, memberDataAvailable: true, roleNamesById: names,
  });
  assert.equal(matching.status, 'match');
  assert.deepEqual(matching.missingRoleNames, []);
});

test('unconfigured, unlinked, and unavailable member states stay distinct', () => {
  assert.equal(evaluateRankRoleStatus({
    user: { userId: 'discord-2', womRank: 'Recruit' }, ranks, memberRoleIds: [], memberFound: true, memberDataAvailable: true,
  }).status, 'unmapped_rank');
  assert.equal(evaluateRankRoleStatus({
    user: { userId: '', womRank: 'Leader' }, ranks, memberRoleIds: [], memberFound: false, memberDataAvailable: true,
  }).status, 'not_linked');
  assert.equal(evaluateRankRoleStatus({
    user: { userId: 'discord-3', womRank: 'Leader' }, ranks, memberRoleIds: [], memberFound: false, memberDataAvailable: false,
  }).status, 'unavailable');
});

test('rank endpoints persist role mappings and Users responses include live role checks', () => {
  assert.match(botSource, /discordRoleIds:\s*\{\s*type:\s*\[String\],\s*default:\s*\[\]/);
  assert.match(botSource, /pathname === '\/api\/discord\/roles'/);
  assert.match(botSource, /pathname === '\/api\/discord\/roles\/refresh'/);
  assert.match(botSource, /validateRankDiscordRoleIds\(data\.discordRoleIds\)/);
  assert.match(botSource, /discordRoleIds',\s*'minDays'/);
  assert.match(botSource, /rankRoleCheck:\s*evaluateRankRoleStatus/);
  assert.match(botSource, /memberRoleIds:\s*discordMembersById\.get\(user\.userId\)\?\.roleIds/);
});
