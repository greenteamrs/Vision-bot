const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');

function fixture() {
  const nodes = new Map();
  const requests = [];
  const context = vm.createContext({
    document: { getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, {
        value: '', checked: false, dataset: {}, classList: { add() {}, remove() {} },
      });
      return nodes.get(id);
    } },
    hydrateDashboardLockControls() {},
    currentRanks: [],
    discordRoleCatalog: [],
    discordRoleCatalogError: '',
    rankRoleSelection: new Set(),
    renderRankRoleOptions() {},
    closeRankModal() {}, loadRanks() {}, showToast() {},
    api: async (...args) => { requests.push(args); return { ok: true, json: async () => ({ _id: 'season' }) }; },
  });
  vm.runInContext(html.slice(
    html.indexOf('  async function saveRankPriorities('),
    html.indexOf('  function openRankModal('),
  ), context);
  vm.runInContext(html.slice(
    html.indexOf('  function openRankModal('),
    html.indexOf('  function closeRankModal('),
  ), context);
  vm.runInContext(html.slice(
    html.indexOf('  async function saveRank('),
    html.indexOf('  async function deleteRank('),
  ), context);
  return { context, nodes, requests };
}

test('temporary-rank modal initializes, resets, and wires the correct field lock', () => {
  const { context, nodes } = fixture();
  vm.runInContext("openRankModal({_id:'season',name:'Season Winner',isTemporary:true})", context);
  assert.equal(nodes.get('rank-temporary').checked, true);
  assert.equal(nodes.get('rank-temporary').dataset.lockKey, 'rank.season.isTemporary');
  vm.runInContext('openRankModal()', context);
  assert.equal(nodes.get('rank-temporary').checked, false);
  assert.equal(nodes.get('rank-temporary').dataset.lockKey, 'rank.create.isTemporary');
});

test('creating and editing ranks sends the temporary boolean including false', async () => {
  const { context, nodes, requests } = fixture();
  vm.runInContext('openRankModal()', context);
  nodes.get('rank-name').value = 'Season Winner';
  nodes.get('rank-temporary').checked = true;
  await vm.runInContext('saveRank()', context);
  assert.equal(requests[0][0], 'POST');
  assert.equal(requests[0][2].isTemporary, true);
  context.currentRanks = [{ _id: 'season', order: 1, priorityLevel: 1 }];
  vm.runInContext("openRankModal({_id:'season',name:'Season Winner',isTemporary:true,priorityLevel:1})", context);
  nodes.get('rank-temporary').checked = false;
  await vm.runInContext('saveRank()', context);
  const patch = requests.find(request => request[0] === 'PATCH');
  assert.equal(patch[1], '/api/ranks/season');
  assert.equal(patch[2].isTemporary, false);
});

test('all dashboard sections can fill available width and rank tables can scroll', () => {
  assert.doesNotMatch(html, /main\s*\{[^}]*max-width:\s*900px/);
  assert.match(html, /\.section\s*\{[^}]*width:\s*100%/);
  assert.match(html, /overflow-x:auto[^>]+id="ranks-table-wrap"/);
});

test('ranks render highest first with priority level before the rank name', async () => {
  const { context, nodes } = fixture();
  context.api = async () => ({ json: async () => [
    { _id: 'low', name: 'Recruit', order: 0, priorityLevel: 2, minLootPoints: 0 },
    { _id: 'high', name: 'Veteran', order: 20, priorityLevel: 1, minLootPoints: 500 },
  ] });
  context.esc = context.escAttr = value => String(value);
  vm.runInContext(html.slice(html.indexOf('  async function loadRanks('), html.indexOf('  async function setRankTemporary(')), context);
  await vm.runInContext('loadRanks()', context);
  const output = nodes.get('ranks-table-body').innerHTML;
  assert.ok(output.indexOf('Veteran') < output.indexOf('Recruit'));
  assert.match(output, />1<\/span><span[^>]*>\s*<button[^>]*onclick="moveRank\(0,-1\)"[^>]*>↑<\/button>\s*<button[^>]*onclick="moveRank\(0,1\)"[^>]*>↓<\/button>\s*<\/span><\/td>\s*<td[^>]*>Veteran/);
  assert.match(output, />2<\/span><span[^>]*>\s*<button[^>]*onclick="moveRank\(1,-1\)"[^>]*>↑<\/button>\s*<button[^>]*onclick="moveRank\(1,1\)"[^>]*>↓<\/button>\s*<\/span><\/td>\s*<td[^>]*>Recruit/);
  assert.match(html, /<th>Priority level<\/th>\s*<th>Rank Name<\/th>/);
});

test('editing priority level permits a shared tier and validates positive whole numbers', async () => {
  const { context, nodes, requests } = fixture();
  context.currentRanks = [
    { _id: 'high', name: 'Veteran', order: 20, priorityLevel: 1 },
    { _id: 'low', name: 'Recruit', order: 0, priorityLevel: 2 },
  ];
  vm.runInContext("openRankModal(currentRanks[0])", context);
  assert.equal(nodes.get('rank-priority').value, 1);
  context.api = async (...args) => {
    requests.push(args);
    return { ok: true, json: async () => ({ _id: 'high' }) };
  };
  nodes.get('rank-priority').value = '0';
  await vm.runInContext('saveRank()', context);
  assert.equal(requests.length, 0);
  nodes.get('rank-priority').value = '2';
  await vm.runInContext('saveRank()', context);
  const reorder = requests.find(request => request[1] === '/api/ranks/priorities');
  assert.deepEqual(JSON.parse(JSON.stringify(reorder[2].priorities)), [
    { id: 'low', priorityLevel: 2 }, { id: 'high', priorityLevel: 2 },
  ]);
});

test('saving a rank includes all selected Discord role IDs', async () => {
  const { context, nodes, requests } = fixture();
  vm.runInContext('openRankModal()', context);
  nodes.get('rank-name').value = 'Leader';
  context.rankRoleSelection = new Set(['12345678901234567', '23456789012345678']);
  await vm.runInContext('saveRank()', context);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0][2].discordRoleIds)), [
    '12345678901234567',
    '23456789012345678',
  ]);
});

test('rank table displays configured Discord roles', async () => {
  const { context, nodes } = fixture();
  context.esc = context.escAttr = value => String(value);
  context.api = async (_method, path) => path === '/api/ranks'
    ? { ok: true, json: async () => [{
      _id: 'leader', name: 'Leader', order: 1, priorityLevel: 1, minLootPoints: 0,
      discordRoleIds: ['12345678901234567'],
    }] }
    : { ok: true, json: async () => ({ roles: [{ id: '12345678901234567', name: 'High Council' }] }) };
  vm.runInContext(html.slice(html.indexOf('  async function loadRanks('), html.indexOf('  async function setRankTemporary(')), context);
  await vm.runInContext('loadRanks()', context);
  assert.match(nodes.get('ranks-table-body').innerHTML, /High Council/);
});

test('Users table role check identifies missing mapped roles', () => {
  const context = vm.createContext({ esc: value => String(value), escAttr: value => String(value) });
  vm.runInContext(html.slice(
    html.indexOf('  function renderUserRankRoleCheck('),
    html.indexOf('  function renderPagination('),
  ), context);
  const output = vm.runInContext(`renderUserRankRoleCheck({
    status: 'missing',
    rankName: 'Leader',
    missingRoleNames: ['Visionaries']
  })`, context);
  assert.match(output, /Missing/);
  assert.match(output, /Visionaries/);
});
