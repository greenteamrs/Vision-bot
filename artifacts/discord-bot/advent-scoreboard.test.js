const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(`${__dirname}/dashboard.html`, 'utf8');
const start = source.indexOf('  function buildAdventScoreboard(');
const end = source.indexOf('  function renderAdventScoreboard(', start);
const build = vm.runInNewContext(`(${source.slice(start, end).trim()})`);
const renderStart = end;
const renderEnd = source.indexOf('  function renderAdventSubmissions(', renderStart);
const score = (submissions, run) => JSON.parse(JSON.stringify(build(submissions, run)));
const entry = (userId, day, status, username = userId, rsn = '') => ({ userId, username, rsn, day, status });

test('advent scoreboard counts distinct approved days and ranks ties equally', () => {
  const { rows } = score([
    entry('a', 1, 'approved'), entry('a', 1, 'approved'), entry('a', 2, 'pending'),
    entry('b', 1, 'rejected'), entry('b', 2, 'approved'), entry('c', 1, 'pending'),
    entry('d', 1, 'approved'), entry('d', 2, 'approved'),
  ], { state: 'running', day: 3 });
  assert.deepEqual(rows.map(row => [row.userId, row.points, row.place, row.missed]),
    [['d', 2, 1, 0], ['a', 1, 2, 1], ['b', 1, 2, 1], ['c', 0, 3, 2]]);
});
test('advent scoreboard excludes today and future days from missed totals', () => {
  for (const state of ['running', 'paused']) {
    assert.equal(score([entry('a', 1, 'approved')], { state, day: 2 }).rows[0].missed, 0);
  }
  assert.equal(score([entry('a', 1, 'pending')], { state: 'running', day: 1 }).rows[0].missed, 0);
  assert.equal(score([entry('a', 1, 'approved')], { state: 'completed', day: 26 }).rows[0].missed, 24);
});
test('advent scoreboard handles reset, invalid entries, and duplicate display names', () => {
  assert.deepEqual(score([], { state: 'idle', day: 0 }).rows, []);
  const { rows } = score([
    entry('a', 1, 'rejected', 'Same'), entry('a', 1, 'pending', 'Same'),
    entry('a', 1, 'approved', 'Same'), entry('b', 1, 'pending', 'Same'),
    entry('', 1, 'approved'), entry('a', 26, 'approved'), entry('a', 0, 'approved'),
    entry('a', 2, 'unknown'),
  ], { state: 'running', day: 1 });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].points, 1);
  assert.equal(rows[1].points, 0);
  assert.equal(rows[0].days[1], 'approved');
});

test('advent scoreboard renders only Place, RSN, and Score', () => {
  const host = { innerHTML: '' };
  const submissions = [
    entry('a', 1, 'approved', 'DiscordAlpha', 'Alpha RSN'),
    entry('b', 1, 'approved', 'DiscordBeta', 'Beta RSN'),
  ];
  const context = {
    document: { getElementById: id => id === 'advent-scoreboard' ? host : null },
    adventState: { submissions, run: { state: 'running', day: 2 } },
    buildAdventScoreboard: build,
    esc: value => String(value),
  };
  vm.runInNewContext(`(${source.slice(renderStart, renderEnd).trim()})`, context)();
  assert.match(host.innerHTML, /<th scope="col">Place<\/th><th scope="col">RSN<\/th><th scope="col">Score<\/th>/);
  assert.match(host.innerHTML, /<td>1<\/td><td>Alpha RSN<span class="advent-score-discord">Discord: DiscordAlpha<\/span><\/td><td>1<\/td>/);
  assert.match(host.innerHTML, /<td>1<\/td><td>Beta RSN<span class="advent-score-discord">Discord: DiscordBeta<\/span><\/td><td>1<\/td>/);
  assert.doesNotMatch(host.innerHTML, /Missed|Completed \/ 25|<details>/);
});
