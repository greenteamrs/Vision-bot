'use strict';

function normalizeRankName(name) {
  return String(name || '').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase();
}

function normalizeDiscordRoleIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('Discord roles must be a list.');
  const ids = value.map(id => String(id || '').trim());
  if (ids.some(id => !/^\d{17,20}$/.test(id))) {
    throw new Error('Choose valid Discord roles from this server.');
  }
  return [...new Set(ids)];
}

function evaluateRankRoleStatus({
  user,
  ranks,
  memberRoleIds,
  memberFound,
  memberDataAvailable,
  roleNamesById = new Map(),
}) {
  if (!user?.userId) return { status: 'not_linked', rankName: '' };

  const rankName = String(user.womRank || user.permanentRank || '').trim();
  const rank = (ranks || []).find(item => normalizeRankName(item.name) === normalizeRankName(rankName));
  if (!rank) return { status: rankName ? 'unmapped_rank' : 'unknown_rank', rankName };

  const expectedRoleIds = normalizeDiscordRoleIds(rank.discordRoleIds);
  const expectedRoleNames = expectedRoleIds.map(id => roleNamesById.get(id) || id);
  if (!expectedRoleIds.length) return { status: 'no_roles', rankName, expectedRoleNames: [] };
  if (!memberDataAvailable) return { status: 'unavailable', rankName, expectedRoleNames };
  if (!memberFound) return { status: 'not_in_server', rankName, expectedRoleNames };

  const heldRoles = new Set((memberRoleIds || []).map(String));
  const missingRoleIds = expectedRoleIds.filter(id => !heldRoles.has(id));
  return {
    status: missingRoleIds.length ? 'missing' : 'match',
    rankName,
    expectedRoleNames,
    missingRoleNames: missingRoleIds.map(id => roleNamesById.get(id) || id),
  };
}

module.exports = { normalizeDiscordRoleIds, evaluateRankRoleStatus };
