'use strict';

const normalizeRsn = value => String(value || '').trim().toLowerCase();

function membershipRsn(membership) {
  return String(membership?.player?.displayName || membership?.player?.username || '').trim();
}

function membershipRank(membership) {
  const raw = membership?.role ?? membership?.rank ?? membership?.groupRole ?? membership?.memberRole ?? '';
  return typeof raw === 'string'
    ? raw.trim()
    : String(raw?.name || raw?.title || '').trim();
}

function droptrackerRsn(member) {
  return String(member?.player_name || member?.name || member?.username || '').trim();
}

function primaryRsn(user) {
  const names = Array.isArray(user?.rsNames) ? user.rsNames : [];
  return String(names.find(name => String(name || '').trim()) || user?.rsName || '').trim();
}

function isPrimaryRsn(user, rsName) {
  return normalizeRsn(primaryRsn(user)) === normalizeRsn(rsName);
}

function buildUnlinkedWomUsers(memberships, users) {
  return buildUnlinkedRsnUsers(memberships, [], users);
}

function buildUnlinkedRsnUsers(womMemberships, droptrackerMembers, users) {
  const linkedNames = new Set();
  for (const user of users || []) {
    linkedNames.add(normalizeRsn(user.rsName));
    for (const name of user.rsNames || []) linkedNames.add(normalizeRsn(name));
  }
  linkedNames.delete('');

  const unlinked = new Map();
  function addUnlinked(rsName, source, rank = '') {
    const normalized = normalizeRsn(rsName);
    if (!normalized || linkedNames.has(normalized)) return;
    const existing = unlinked.get(normalized);
    if (existing) {
      if (!existing.unlinkedSources.includes(source)) existing.unlinkedSources.push(source);
      if (!existing.womRank && rank) existing.womRank = rank;
      return;
    }
    unlinked.set(normalized, {
      _id: `unlinked:${normalized}`,
      userId: '',
      username: '',
      rsName,
      rsNames: [rsName],
      womRank: rank,
      isUnlinkedRsn: true,
      unlinkedSources: [source],
      level: 0,
      xp: 0,
      lootPoints: 0,
    });
  }
  for (const membership of womMemberships || []) {
    addUnlinked(membershipRsn(membership), 'Wise Old Man', membershipRank(membership));
  }
  for (const member of droptrackerMembers || []) addUnlinked(droptrackerRsn(member), 'DropTracker');
  return [...unlinked.values()];
}

function filterUsersToWomGroup(users, memberships) {
  const womNames = new Set((memberships || []).map(membership => normalizeRsn(membershipRsn(membership))));
  womNames.delete('');
  return (users || []).filter(user =>
    [user.rsName, ...(user.rsNames || [])].some(name => womNames.has(normalizeRsn(name))),
  );
}

async function fetchWomMemberships(groupId, fetchImpl = fetch) {
  const id = String(groupId || '').trim();
  if (!id) return { memberships: [], error: 'No WOM Group ID set.' };
  const headers = { 'User-Agent': 'VisionaryBot/1.0', 'x-user-agent': 'VisionaryBot/1.0' };
  let endpointError = '';

  try {
    const response = await fetchImpl(
      `https://api.wiseoldman.net/v2/groups/${encodeURIComponent(id)}/memberships?limit=500`,
      { headers },
    );
    if (response.ok) {
      const body = await response.json();
      const memberships = Array.isArray(body) ? body
        : Array.isArray(body.memberships) ? body.memberships
          : Array.isArray(body.data) ? body.data
            : null;
      if (memberships) return { memberships, error: '' };
      endpointError = 'WOM memberships response did not contain a member list.';
    } else {
      endpointError = `WOM memberships endpoint returned ${response.status}.`;
    }
  } catch (error) {
    endpointError = `Could not reach the WOM memberships endpoint: ${error.message}`;
  }

  try {
    const response = await fetchImpl(
      `https://api.wiseoldman.net/v2/groups/${encodeURIComponent(id)}`,
      { headers },
    );
    if (!response.ok) {
      return { memberships: [], error: `${endpointError} Group lookup returned ${response.status}.` };
    }
    const body = await response.json();
    const memberships = Array.isArray(body.memberships) ? body.memberships
      : Array.isArray(body.members) ? body.members
        : null;
    if (!memberships) {
      return { memberships: [], error: `${endpointError} WOM group response did not contain a member list.` };
    }
    return { memberships, error: '' };
  } catch (error) {
    return { memberships: [], error: `${endpointError} Could not reach WOM group lookup: ${error.message}` };
  }
}

module.exports = {
  buildUnlinkedWomUsers,
  buildUnlinkedRsnUsers,
  droptrackerRsn,
  filterUsersToWomGroup,
  fetchWomMemberships,
  isPrimaryRsn,
  membershipRank,
  membershipRsn,
  normalizeRsn,
  primaryRsn,
};
