const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
const syncCode = source.slice(
  source.indexOf('async function syncDroptrackerMembers()'),
  source.indexOf('async function getDroptrackerTopPlayers('),
);

function fixture(result, playerResult = { players: [] }, env = { DROPTRACKER_V2_API_KEY: 'v2' }) {
  const writes = [];
  const lookups = [];
  const context = vm.createContext({
    process: { env },
    dtFetch: async () => result,
    loadDroptrackerPlayersWithActivity: async () => playerResult,
    escapeRegex: value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    User: {
      findOne: async query => {
        lookups.push(query);
        if (query.userId === '123') return { _id: 'db1', userId: '123', rsName: 'Known' };
        if (query.userId === '789') return { _id: 'db3', userId: '789', rsName: 'Roster Only' };
        if (query.$or?.[0].rsName.$regex.test('By Name')) return { _id: 'db2', userId: '456' };
        if (query.$or?.[0].rsName.$regex.test('Roster Only')) return { _id: 'db3', userId: '789' };
        return null;
      },
      updateOne: async () => {},
      updateMany: async (query, update) => writes.push(JSON.parse(JSON.stringify({ query, update }))),
    },
  });
  vm.runInContext(syncCode, context);
  return { run: () => vm.runInContext('syncDroptrackerMembers()', context), writes, lookups };
}

test('DropTracker confirms only roster members whose plugin has reported settings', async () => {
  const { run, writes, lookups } = fixture({ data: [
    { player_name: 'Known', discord_id: '123' },
    { player_name: 'By Name' },
    { player_name: 'Roster Only', discord_id: '789' },
  ] }, { players: [
    { name: 'Known', plugin_config: { settings: {} }, discord: { discord_id: '123' } },
    { name: 'By Name', plugin_config: { plugin_version: '6.1.20' } },
    { name: 'Roster Only', last_seen: '2026-12-01T12:00:00Z', plugin_config: null, discord: { discord_id: '789' } },
  ] });
  await run();
  assert.equal(lookups[0].userId, '123');
  assert.deepEqual(writes[0], {
    query: { userId: { $in: ['123', '456'] } }, update: { $set: { droptrackerSetup: true } },
  });
  assert.deepEqual(writes[1], {
    query: { userId: { $nin: ['123', '456'] } }, update: { $set: { droptrackerSetup: false } },
  });
});

test('failed or malformed DropTracker sync preserves existing confirmation status', async () => {
  for (const response of [{ error: 'Unavailable' }, { data: {} }, { data: null }]) {
    const { run, writes } = fixture(response);
    assert.ok((await run()).error);
    assert.equal(writes.length, 0);
  }
  const { run, writes } = fixture({ data: { members: [{ player_name: 'Known' }] } }, { error: 'Activity unavailable' });
  assert.ok((await run()).error);
  assert.equal(writes.length, 0);
});

test('successful empty export clears outdated confirmations', async () => {
  const { run, writes } = fixture({ data: { members: [] } }, { players: [] });
  await run();
  assert.deepEqual(writes[1].query, { userId: { $nin: [] } });
  assert.equal(writes[1].update.$set.droptrackerSetup, false);
});

test('without a v2 key, roster members are confirmed and the v2 API is not called', async () => {
  const { run, writes } = fixture({ data: [
    { player_name: 'Known', discord_id: '123' },
    { player_name: 'By Name' },
  ] }, { error: 'v2 must not be called' }, {});
  assert.equal((await run()).error, undefined);
  assert.deepEqual(writes[0].query, { userId: { $in: ['123', '456'] } });
});

test('DropTracker v2 player loader reads every cursor page with identity data', async () => {
  const helperCode = source.slice(
    source.indexOf('async function fetchDroptrackerGroupPlayers('),
    source.indexOf('async function loadDroptrackerPlayersWithActivity('),
  );
  const calls = [];
  const context = vm.createContext({ URLSearchParams });
  vm.runInContext(helperCode, context);
  context.fetchStub = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      json: async () => calls.length === 1
        ? { players: [{ name: 'First', last_seen: null }], next_cursor: 77 }
        : { players: [{ name: 'Second', last_seen: '2026-12-01T00:00:00Z' }] },
    };
  };
  const result = await vm.runInContext(
    "fetchDroptrackerGroupPlayers('42', 'test-key', fetchStub)",
    context,
  );
  assert.equal(result.error, '');
  assert.equal(result.players.length, 2);
  assert.match(calls[0].url, /\/v2\/groups\/42\/players\?/);
  assert.match(calls[0].url, /include=identity%2Cdiscord%2Cplugin_config/);
  assert.match(calls[0].url, /limit=100/);
  assert.match(calls[1].url, /cursor=77/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
  context.fetchStub = async () => ({
    ok: true,
    json: async () => ({ players: [{ name: 'First', plugin_config: { error: 'unavailable' } }] }),
  });
  const unavailable = await vm.runInContext("fetchDroptrackerGroupPlayers('42', 'test-key', fetchStub)", context);
  assert.match(unavailable.error, /temporarily unavailable/);
});

test('Users table displays WOM rank, confirmation icons and missing-RSN text', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const nodes = {
    'user-search': { value: '' },
    'users-table-body': { innerHTML: '' },
    'user-list-status': { textContent: '', style: {} },
  };
  const requests = [];
  const context = vm.createContext({
    document: { getElementById: id => nodes[id] },
    api: async (method, url) => { requests.push({ method, url }); return { ok: true, json: async () => ({
      users: [
        { userId: '1', womRank: 'Veteran', droptrackerSetup: true },
        { userId: '2', droptrackerSetup: false },
        { _id: 'unlinked:test player', rsName: 'Test Player', rsNames: ['Test Player'], womRank: 'Member', isUnlinkedRsn: true, unlinkedSources: ['Wise Old Man', 'DropTracker'] },
      ], pages: 1,
    }) }; },
    updateSortArrows() {}, renderPagination() {},
    esc: value => String(value), escAttr: value => String(value),
    userSort: 'level', userSortDir: 'desc',
    visionOnlyUsers: true,
    memberStatsRefreshing: new Set(),
  });
  vm.runInContext(html.slice(html.indexOf('  async function loadUsers('), html.indexOf('  function renderPagination(')), context);
  await vm.runInContext('loadUsers(1)', context);
  assert.match(nodes['users-table-body'].innerHTML, /Veteran/);
  assert.match(nodes['users-table-body'].innerHTML, /Unknown/);
  assert.match(nodes['users-table-body'].innerHTML, /✓/);
  assert.match(nodes['users-table-body'].innerHTML, /✕/);
  assert.match(nodes['users-table-body'].innerHTML, /Missing RSN/);
  assert.match(nodes['users-table-body'].innerHTML, /Not linked/);
  assert.match(nodes['users-table-body'].innerHTML, /Test Player/);
  assert.match(nodes['users-table-body'].innerHTML, /Wise Old Man · DropTracker/);
  assert.match(nodes['users-table-body'].innerHTML, /<td style="display:flex;gap:6px;">\s*<span style="color:#555;">—<\/span>/);
  assert.match(requests[0].url, /visionOnly=true/);
});

test('unlinked RSN control opens the Discord member picker and submits the chosen user', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const bot = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
  assert.match(html, /onclick="openRsnLinkModal\(/);
  assert.match(html, /Search Discord members/);
  assert.match(html, /rsn-link-modal'\)\.classList\.add\('open'\)/);
  assert.match(html, /rsn-link-modal'\)\.classList\.remove\('open'\)/);
  assert.match(html, /\/api\/discord\/members/);
  assert.match(html, /\/api\/users\/link-rsn/);
  assert.match(bot, /pathname === '\/api\/discord\/members'/);
  assert.match(bot, /pathname === '\/api\/users\/link-rsn'/);
  assert.match(bot, /loadDroptrackerMembers\(true, settings\)/);
  assert.match(bot, /dashboardEditBlocked\(authUser, res, \[`user\.\$\{userId\}\.rsNames`\]\)/);
});

test('Vision-only Users filter is wired through to the WOM-backed API', () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const bot = fs.readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
  assert.match(html, /Show Vision members only/);
  assert.match(html, /visionOnly=\$\{visionOnlyUsers\}/);
  assert.match(bot, /url\.searchParams\.get\('visionOnly'\) === 'true'/);
  assert.match(bot, /filterUsersToWomGroup\(linkedUsers, womResult\.memberships\)/);
  assert.match(bot, /loadDroptrackerMembers\(false, settings\)/);
  assert.match(bot, /buildUnlinkedRsnUsers\(/);
});

test('clicking an unlinked RSN opens the modal and loads Discord choices', async () => {
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const nodes = {
    'rsn-link-name': { textContent: '' },
    'discord-member-search': { value: '' },
    'discord-member-options': { innerHTML: '' },
    'rsn-link-modal': {
      classList: {
        add: value => { nodes['rsn-link-modal'].openedWith = value; },
        remove: value => { nodes['rsn-link-modal'].closedWith = value; },
      },
    },
  };
  const requests = [];
  const context = vm.createContext({
    document: { getElementById: id => nodes[id] },
    api: async (method, url) => {
      requests.push({ method, url });
      return { ok: true, json: async () => ({ members: [
        { id: '12345678901234567', username: 'vision_member', displayName: 'Member Nickname' },
      ] }) };
    },
    esc: value => String(value),
    escAttr: value => String(value),
  });
  const start = html.indexOf('  let discordMemberChoices = [];');
  const end = html.indexOf('  async function linkRsnToDiscordUser(', start);
  vm.runInContext(html.slice(start, end), context);
  await vm.runInContext("openRsnLinkModal('Test RSN')", context);
  assert.equal(nodes['rsn-link-modal'].openedWith, 'open');
  assert.equal(nodes['rsn-link-name'].textContent, 'Test RSN');
  assert.equal(requests[0].url, '/api/discord/members');
  assert.match(nodes['discord-member-options'].innerHTML, /vision_member/);
  vm.runInContext('closeRsnLinkModal()', context);
  assert.equal(nodes['rsn-link-modal'].closedWith, 'open');
});
