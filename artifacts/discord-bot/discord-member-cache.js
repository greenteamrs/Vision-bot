'use strict';

const { toDiscordMemberOption } = require('./rsn-linking');

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_RETRY_DELAY_MS = 60 * 1000;

function buildChoices(members) {
  return [...members.values()]
    .filter(member => member.user && !member.user.bot)
    .map(member => ({
      ...toDiscordMemberOption(member),
      roleIds: member.roles?.cache ? member.roles.cache.map(role => role.id) : [],
    }))
    .filter(member => member.id && member.username)
    .sort((a, b) => a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
}

function createDiscordMemberCache({
  ttlMs = DEFAULT_TTL_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  now = Date.now,
  onRefreshError = () => {},
} = {}) {
  const guildEntries = new Map();

  function refresh(guild, entry) {
    if (entry.inFlight) return entry.inFlight;

    const request = (async () => {
      try {
        const members = await guild.members.fetch();
        entry.choices = buildChoices(members);
        entry.fetchedAt = now();
        entry.retryAfter = 0;
        entry.lastError = null;
        return true;
      } catch (error) {
        entry.retryAfter = now() + retryDelayMs;
        entry.lastError = error;
        onRefreshError(error);
        return false;
      } finally {
        entry.inFlight = null;
      }
    })();

    entry.inFlight = request;
    return request;
  }

  return {
    async get(guild) {
      if (!guild?.id || !guild.members?.fetch) {
        throw new Error('A Discord guild is required to load members.');
      }

      let entry = guildEntries.get(guild.id);
      if (!entry) {
        entry = {
          choices: null,
          fetchedAt: 0,
          retryAfter: 0,
          lastError: null,
          inFlight: null,
        };
        guildEntries.set(guild.id, entry);
      }

      if (entry.choices) {
        const isExpired = now() - entry.fetchedAt >= ttlMs;
        if (isExpired && !entry.inFlight && now() >= entry.retryAfter) {
          // Keep serving the last good list while Discord refreshes in the background.
          void refresh(guild, entry);
        }
        return entry.choices;
      }

      const succeeded = await refresh(guild, entry);
      if (succeeded && entry.choices) return entry.choices;
      throw entry.lastError || new Error('Could not load Discord members.');
    },
    async refresh(guild) {
      if (!guild?.id || !guild.members?.fetch) {
        throw new Error('A Discord guild is required to load members.');
      }
      let entry = guildEntries.get(guild.id);
      if (!entry) {
        entry = {
          choices: null,
          fetchedAt: 0,
          retryAfter: 0,
          lastError: null,
          inFlight: null,
        };
        guildEntries.set(guild.id, entry);
      }
      const succeeded = await refresh(guild, entry);
      if (succeeded && entry.choices) return { members: entry.choices, fetchedAt: entry.fetchedAt };
      throw entry.lastError || new Error('Could not refresh Discord members.');
    },
  };
}

module.exports = { createDiscordMemberCache };
