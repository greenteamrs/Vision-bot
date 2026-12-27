'use strict';

const normalizeRsn = value => String(value || '').trim().toLowerCase();

function appendRsnToUser(user, rsn) {
  const currentNames = Array.isArray(user?.rsNames)
    ? user.rsNames.map(name => String(name || '').trim()).filter(Boolean)
    : [];
  if (!currentNames.length && String(user?.rsName || '').trim()) {
    currentNames.push(String(user.rsName).trim());
  }

  if (currentNames.some(name => normalizeRsn(name) === normalizeRsn(rsn))) {
    return { changed: false, rsName: user.rsName || currentNames[0] || '', rsNames: currentNames };
  }

  const firstRsn = currentNames[0] || String(rsn || '').trim();
  return {
    changed: true,
    // `rsName` is also used as the legacy/current stats identity. Keep the
    // existing first account instead of switching it to a newly linked alt.
    rsName: String(user?.rsName || firstRsn).trim(),
    rsNames: [...currentNames, String(rsn || '').trim()],
  };
}

function toDiscordMemberOption(member) {
  return {
    id: String(member?.id || ''),
    username: String(member?.user?.username || ''),
    displayName: String(member?.displayName || member?.user?.globalName || member?.user?.username || ''),
  };
}

module.exports = { appendRsnToUser, normalizeRsn, toDiscordMemberOption };
