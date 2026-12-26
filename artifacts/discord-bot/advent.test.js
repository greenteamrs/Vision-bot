const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DEFAULT_CHALLENGES, TEST_CHANNEL_ID, clock, liveClock, liveDayDueAt, validateLiveStart,
  actionUpdate, settingsInput, challengeText, assertAccepting, defaultAnnouncement } = require('./advent-domain');
const { createAdventService } = require('./advent-service');
const { renderCalendar } = require('./advent-calendar');
const { Readable } = require('node:stream');
const { createCanvas } = require('@napi-rs/canvas');
const { normalizePng, normalizeCalendarImage, MAX_IMAGE_BYTES, readImageBody } = require('./advent-images');
const { splitAnnouncement } = require('./advent-delivery');

const START = Date.parse('2026-12-01T00:00:00Z');
const defaults = () => ({
  _id: 'test', runId: 'run-test', year: 2026, channelId: TEST_CHANNEL_ID, challenges: [...DEFAULT_CHALLENGES],
  liveStatus:'off', liveFirstPostAt:null, liveRunId:'', liveNextDay:1, liveStartedAt:null,
  state: 'idle', startDay: 0, startedAt: null, revision: 0, dayDurationSeconds: 86400, pausedElapsedMs: 0,
});

function fakeModel({ defaults: makeDefaults = () => ({}), unique }) {
  const rows = [];
  let seq = 0;
  function matches(row, query) {
    return Object.entries(query).every(([key, value]) => {
      if (key === '$or') return value.some(item => matches(row, item));
      if (value && typeof value === 'object' && '$lte' in value) return row[key] && new Date(row[key]) <= value.$lte;
      return row[key] === value;
    });
  }
  const queryResult = operation => {
    const result = Promise.resolve().then(operation);
    return { then: result.then.bind(result), lean: () => result };
  };
  const Model = {
    rows,
    async init() {},
    findById(id) { return queryResult(() => rows.find(row => row._id === id) || null); },
    find(query) {
      return { sort: () => ({ lean: async () => rows.filter(row => matches(row, query)).map(row => ({ ...row })) }) };
    },
    findOne(query) { return queryResult(() => rows.find(row => matches(row, query)) || null); },
    findOneAndUpdate(query, update, options = {}) {
      return queryResult(() => {
        let row = rows.find(item => matches(item, query));
        if (!row && options.upsert) {
          const input = Object.fromEntries(Object.entries(query).filter(([key, value]) => !key.startsWith('$') && typeof value !== 'object'));
          if (rows.some(item => unique.every(key => item[key] === input[key]))) {
            throw Object.assign(new Error('duplicate key'), { code: 11000 });
          }
          row = { _id: String(++seq).padStart(24, '0'), createdAt: new Date(START), ...makeDefaults(), ...input, ...update.$setOnInsert };
          rows.push(row);
        }
        if (!row) return null;
        Object.assign(row, update.$set);
        for (const [key, value] of Object.entries(update.$inc || {})) row[key] = (row[key] || 0) + value;
        return { ...row };
      });
    },
    async updateOne(query, update) {
      const row = rows.find(item => matches(item, query));
      if (row) Object.assign(row, update.$set);
    },
    async deleteMany(query = {}) {
      const before = rows.length;
      const retained = rows.filter(row => !matches(row, query));
      rows.splice(0, rows.length, ...retained);
      return { deletedCount: before - rows.length };
    },
  };
  return Model;
}

function fixture(initialTime = START) {
  let time = initialTime;
  const sent = [];
  const replies = [];
  const f = { blocked: false, sendError: false, channelListError: false, channelListContainsNull: false };
  const AdventTest = fakeModel({ defaults, unique: ['_id'] });
  const AdventSubmission = fakeModel({ unique: ['runId', 'day', 'userId'] });
  const AdventAnnouncement = fakeModel({ unique: ['runId', 'day'] });
  const identityByUserId = new Map();
  const imageFiles = new Map();
  let fileSeq = 0;
  const imageStore = {
    async put(bytes) { const id = `image-${++fileSeq}`; imageFiles.set(id, bytes); return id; },
    async get(id) { if (!imageFiles.has(id)) throw new Error('Image not found'); return imageFiles.get(id); },
    async remove(id) { imageFiles.delete(id); },
  };
  const channelRecords = new Map([
    [TEST_CHANNEL_ID, { id: TEST_CHANNEL_ID, name: 'advent-test', guildId:'guild', type:0, canSend:true }],
    ['1572351838823653398', { id:'1572351838823653398', name:'events', guildId:'guild', type:0, canSend:true }],
    ['1572979916637601933', { id:'1572979916637601933', name:'daily-challenges', guildId:'guild', type:0, canSend:true }],
    ['1572980025450307756', { id:'1572980025450307756', name:'picture-submissions', guildId:'guild', type:0, canSend:true }],
    ['1572351838823653399', { id:'1572351838823653399', name:'other-server', guildId:'other-guild', type:0, canSend:true }],
    ['1572351838823653400', { id:'1572351838823653400', name:'voice', guildId:'guild', type:2, canSend:true }],
    ['1572351838823653401', { id:'1572351838823653401', name:'no-permission', guildId:'guild', type:0, canSend:false }],
  ]);
  const makeChannel = record => ({
    ...record, isTextBased: () => [0, 5].includes(record.type),
    permissionsFor: () => ({ has: permission => record.canSend || permission === 'ViewChannel' }),
    messages: { fetch: async () => ({ find: predicate => sent.find(predicate) }) },
    send: async payload => {
      if (f.sendError || (f.imageSendError && payload.files) || (f.textSendError && payload.content)) throw new Error('Missing channel permissions');
      const message = { ...payload, id: `sent-${sent.length + 1}`, channelId:record.id, author: { id: 'bot' }, createdTimestamp: time,
        attachments: { some: predicate => (payload.files || []).some(file => predicate({name:file.name})) } };
      sent.push(message);
      return message;
    },
  });
  const client = {
    user: { id: 'bot' },
    channels: { fetch: async id => {
      const record = channelRecords.get(id);
      if (!record) throw new Error('Unknown channel');
      return makeChannel(record);
    } },
  };
  const service = createAdventService({
    client, AdventTest, AdventSubmission, AdventAnnouncement, imageStore, now: () => time,
    loadUserIdentities: async userIds => new Map(userIds
      .filter(userId => identityByUserId.has(userId))
      .map(userId => [userId, identityByUserId.get(userId)])),
    listChannels: async () => {
      if (f.channelListError) throw new Error('Discord API unavailable');
      const found = [...channelRecords.values()].filter(record =>
        record.guildId === 'guild' && [0, 5].includes(record.type) && record.canSend)
        .map(({ id, name, type }) => ({ id, name, type }));
      return f.channelListContainsNull ? [null, ...found] : found;
    },
    canAdminSubmit: interaction => interaction.member?.admin === true,
    readBody: async req => req.body,
    sendJson: (res, code, data) => Object.assign(res, { code, data }),
    dashboardEditBlocked: async (_auth, res) => {
      if (f.blocked) Object.assign(res, { code: 403, data: { error: 'Field is locked' } });
      return f.blocked;
    },
  });
  async function api(method, suffix = '', body = {}, role = 'admin') {
    const response = {
      writeHead(code, headers) { Object.assign(this, { code, headers }); },
      end(bytes) { this.bytes = bytes; },
    };
    const req = Buffer.isBuffer(body)
      ? Object.assign(Readable.from([body]), { method, headers: {
        'content-type':body[0] === 0xff && body[1] === 0xd8 ? 'image/jpeg' : 'image/png',
      } })
      : { method, body };
    const url = new URL(`/api/advent/test${suffix}`, 'http://test');
    await service.handleApi(req, response, url.pathname, url.searchParams, { role, sub: 'staff' });
    return response;
  }
  async function message({ channelId = TEST_CHANNEL_ID, image = true, userId = 'member1', note = '', contentType = 'image/png',
    admin = false, commandName = 'adventsubmit', day = 1, targetId = 'late-member', targetBot = false, missingMember = false } = {}) {
    await service.handleCommand({
      channelId, guildId: 'guild', commandName, member: { admin },
      guild: { members: { fetch: async () => missingMember ? null : { id: targetId } } },
      user: { id: userId, username: userId },
      options: {
        getAttachment: name => name === 'screenshot' && image ? { id: 'pic1', name: 'proof.png', contentType, url: 'https://cdn.discordapp.com/attachments/pic.png' } : null,
        getString: name => name === 'note' ? note : null,
        getInteger: () => day,
        getUser: () => ({ id: targetId, username: targetId, bot: targetBot }),
      },
      deferReply: async () => {},
      editReply: async payload => {
        replies.push(payload.content);
        return { id: 'saved-proof-message', attachments: { first: () => ({ id: 'saved-proof', url: 'https://cdn.discordapp.com/attachments/saved-proof.png' }) } };
      },
      reply: async payload => { assert.equal(payload.ephemeral, true); replies.push(payload.content); },
    });
  }
  Object.assign(f, {
    service, api, message, sent, replies, AdventTest, AdventSubmission, AdventAnnouncement, imageFiles, identityByUserId,
    advance: milliseconds => { time += milliseconds; },
  });
  return f;
}

test('live UTC clock starts on the chosen timestamp then changes days at midnight', () => {
  const config = {
    runId:'live-run', liveStatus:'running',
    liveFirstPostAt:new Date('2026-12-01T23:30:00.000Z'),
  };
  const beforeMidnight = liveClock(config, Date.parse('2026-12-01T23:59:59.000Z'));
  assert.equal(beforeMidnight.day, 1);
  assert.equal(beforeMidnight.opened, 1);
  assert.equal(beforeMidnight.dayEndsAt, '2026-12-02T00:00:00.000Z');
  assert.equal(liveClock(config, Date.parse('2026-12-02T00:00:00.000Z')).day, 2);
  assert.equal(liveDayDueAt(config.liveFirstPostAt, 1).toISOString(), '2026-12-01T23:30:00.000Z');
  assert.equal(liveDayDueAt(config.liveFirstPostAt, 2).toISOString(), '2026-12-02T00:00:00.000Z');
  assert.equal(liveDayDueAt(config.liveFirstPostAt, 26).toISOString(), '2026-12-26T00:00:00.000Z');
  assert.equal(validateLiveStart('2026-12-01T00:01:00.000Z', START).toISOString(), '2026-12-01T00:01:00.000Z');
  assert.throws(() => validateLiveStart('2026-12-01T01:00:00+01:00', START), /in UTC/);
  assert.throws(() => validateLiveStart('2026-11-30T23:59:59.000Z', START), /future/);
});

test('scheduling pauses test participation but keeps submissions until canceled or launch', async () => {
  const f = fixture();
  f.AdventSubmission.rows.push(
    { runId:'run-test', day:1, userId:'pending', status:'pending' },
    { runId:'run-test', day:1, userId:'approved', status:'approved' },
    { runId:'older-test-run', day:1, userId:'rejected', status:'rejected' },
  );
  const schedule = await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-02T12:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  assert.equal(schedule.code, 200);
  assert.equal(schedule.data.live.status, 'scheduled');
  assert.equal(f.AdventSubmission.rows.length, 3);
  assert.equal((await f.api('POST', '/actions', { action:'start' })).code, 400);
  await f.message();
  assert.match(f.replies.at(-1), /submissions are paused/);
  assert.equal((await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-02T12:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  }, 'mod')).code, 403);
  const cancel = await f.api('POST', '/live/cancel');
  assert.equal(cancel.code, 200);
  assert.equal(cancel.data.live.status, 'off');
  assert.equal(f.AdventSubmission.rows.length, 3);
  assert.equal((await f.api('POST', '/actions', { action:'start' })).code, 200);
});

test('live scheduling requires explicit confirmation, a future UTC time and an idle test', async () => {
  const f = fixture();
  assert.equal((await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T01:00:00.000Z',
  })).code, 400);
  assert.equal((await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T01:00:00+01:00', confirmation:'PROMOTE LIVE CALENDAR',
  })).code, 400);
  assert.equal((await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-11-30T23:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  })).code, 400);
  await f.api('POST', '/actions', { action:'start' });
  assert.equal((await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-02T00:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  })).code, 400);
  assert.equal((await f.api('POST', '/live/cancel', {}, 'mod')).code, 403);
});

test('scheduled conversion clears every test submission and starts a fresh UTC live scoreboard', async () => {
  const f = fixture();
  f.AdventSubmission.rows.push(
    { _id:'1', runId:'run-test', day:1, userId:'pending', status:'pending' },
    { _id:'2', runId:'run-test', day:2, userId:'approved', status:'approved' },
    { _id:'3', runId:'archived-test', day:3, userId:'rejected', status:'rejected' },
  );
  await f.api('PATCH', '/channel', { channelId:'1572351838823653398' });
  await f.api('PATCH', '/challenges/1', { text:'Test a live challenge' });
  const scheduled = await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T12:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  const liveRunId = scheduled.data.config.liveRunId;
  assert.equal(f.AdventSubmission.rows.length, 3, 'records remain intact before the launch');
  f.advance(12 * 60 * 60 * 1000);
  await f.service.run();
  assert.equal(f.AdventSubmission.rows.length, 0);
  const first = await f.api('GET');
  assert.equal(first.data.live.status, 'running');
  assert.equal(first.data.run.id, liveRunId);
  assert.equal(first.data.run.day, 1);
  assert.equal(first.data.submissions.length, 0);
  assert.equal(f.AdventAnnouncement.rows[0].runId, liveRunId);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'sent');
  assert.equal(f.sent.length, 2, 'the picture posts before the challenge message');
  assert.ok(f.sent.every(message => message.channelId === '1572351838823653398'));
  assert.ok(f.sent[0].files?.length);
  assert.match(f.sent[1].content, /Test a live challenge/);
  await f.service.run();
  assert.equal(f.sent.length, 2, 're-running the scheduler does not duplicate the live announcement');
  await f.message({ channelId:'1572351838823653398', userId:'live-member' });
  assert.equal(f.AdventSubmission.rows[0].runId, liveRunId);
  assert.equal(f.AdventSubmission.rows[0].day, 1);
  f.advance(12 * 60 * 60 * 1000);
  await f.message({ channelId:'1572351838823653398', userId:'too-early-for-day-2' });
  assert.match(f.replies.at(-1), /not accepting pictures/);
  await f.service.run();
  const second = await f.api('GET');
  assert.equal(second.data.run.day, 2);
  assert.equal(f.AdventAnnouncement.rows.find(row => row.day === 2).runId, liveRunId);
  assert.equal(f.sent.length, 4);
  await f.message({ channelId:'1572351838823653398', userId:'live-member-2' });
  assert.equal(f.AdventSubmission.rows.find(row => row.userId === 'live-member-2').day, 2);
});

test('Dec 1 at 00:00 UTC posts the first live picture only at the scheduled instant', async () => {
  const f = fixture(START - 60000);
  await f.api('PATCH', '/channel', { channelId:'1572351838823653398' });
  f.AdventSubmission.rows.push(
    { _id:'test-pending', runId:'run-test', day:1, userId:'pending', status:'pending' },
  );
  const scheduled = await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T00:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  assert.equal(scheduled.code, 200);
  assert.equal(scheduled.data.live.firstPostAt.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(f.sent.length, 0);
  assert.equal(f.AdventSubmission.rows.length, 1);

  f.advance(59999);
  await f.service.run();
  assert.equal(f.sent.length, 0, 'the bot waits until the exact scheduled UTC instant');
  assert.equal(f.AdventSubmission.rows.length, 1, 'test submissions remain until launch');

  f.advance(1);
  await f.service.run();
  const live = await f.api('GET');
  assert.equal(live.data.live.status, 'running');
  assert.equal(live.data.run.day, 1);
  assert.equal(f.AdventSubmission.rows.length, 0, 'test submissions are cleared at conversion');
  assert.equal(f.sent.length, 2, 'the first picture and challenge text are both sent');
  assert.ok(f.sent.every(message => message.channelId === '1572351838823653398'));
  assert.ok(f.sent[0].files?.length, 'picture is sent first');
  assert.match(f.sent[1].content, /December 1 advent challenge/);
  assert.equal(live.data.announcements[0].channelId, '1572351838823653398');
});

test('live challenge and channel edits preserve the current run and approved scores', async () => {
  const f = fixture(START - 60000);
  await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T00:00:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  f.advance(60000);
  await f.service.run();
  const firstLive = await f.api('GET');
  const liveRunId = firstLive.data.run.id;
  assert.equal(firstLive.data.live.status, 'running');

  await f.message({ channelId:TEST_CHANNEL_ID, userId:'scoring-member' });
  const submissionId = f.AdventSubmission.rows[0]._id;
  assert.equal((await f.api('POST', `/submissions/${submissionId}/review`, { status:'approved' })).code, 200);
  const scoreBeforeEdit = f.AdventSubmission.rows.filter(row =>
    row.runId === liveRunId && row.status === 'approved').length;
  assert.equal(scoreBeforeEdit, 1);

  const channelEdit = await f.api('PATCH', '/channel', {
    broadcastChannelId:'1572979916637601933',
    submissionChannelId:'1572980025450307756',
  });
  const challengeEdit = await f.api('PATCH', '/challenges/2', { text:'Updated day two challenge' });
  assert.equal(channelEdit.code, 200);
  assert.equal(challengeEdit.code, 200);
  assert.equal(challengeEdit.data.run.id, liveRunId);
  assert.equal(challengeEdit.data.config.challenges[1], 'Updated day two challenge');
  assert.equal(challengeEdit.data.submissions.length, 1);
  assert.equal(challengeEdit.data.submissions[0].status, 'approved');

  await f.message({ channelId:'1572980025450307756', userId:'new-channel-member' });
  assert.equal(f.AdventSubmission.rows.find(row => row.userId === 'new-channel-member')?.runId, liveRunId);
  await f.message({ channelId:'1572351838823653398', userId:'old-channel-member' });
  assert.match(f.replies.at(-1), /selected channel/);

  assert.equal((await f.api('DELETE', '/images/2')).code, 400, 'live image editing remains locked');
  assert.equal((await f.api('PATCH', '', { year:2030 })).code, 400, 'other live calendar settings remain locked');

  f.advance(24 * 60 * 60 * 1000);
  await f.service.run();
  const nextDay = await f.api('GET');
  assert.equal(nextDay.data.run.id, liveRunId);
  assert.equal(nextDay.data.run.day, 2);
  assert.equal(nextDay.data.submissions.filter(row => row.status === 'approved').length, scoreBeforeEdit);
  assert.equal(f.sent.slice(-2).every(message => message.channelId === '1572979916637601933'), true);
  assert.match(f.sent.at(-1).content, /Updated day two challenge/);
  assert.match(f.sent.at(-1).content, /<\#1572980025450307756>/);
  assert.equal(nextDay.data.config.broadcastChannelId, '1572979916637601933');
  assert.equal(nextDay.data.config.submissionChannelId, '1572980025450307756');
});

test('simulated live calendar posts all 25 days and the final closing picture at UTC midnight', async () => {
  const f = fixture();
  await f.api('PATCH', '/messages/closing', { text:'Live calendar closed. {day} doors are open.' });
  await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T00:01:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  f.advance(60000);
  await f.service.run();
  for (let day = 2; day <= 26; day++) {
    f.advance(day === 2 ? 23 * 60 * 60 * 1000 + 59 * 60 * 1000 : 24 * 60 * 60 * 1000);
    await f.service.run();
  }
  const final = await f.api('GET');
  const liveRunId = final.data.config.liveRunId;
  assert.equal(final.data.live.status, 'completed');
  assert.equal(final.data.live.nextDay, 27);
  assert.equal(final.data.run.day, 26);
  assert.equal(final.data.announcements.length, 26);
  assert.ok(final.data.announcements.every(row => row.runId === liveRunId && row.status === 'sent'));
  assert.equal(f.sent.length, 52, 'every daily or closing announcement has one image and one text message');
  for (let day = 1; day <= 26; day++) {
    const [picture, text] = f.sent.slice((day - 1) * 2, day * 2);
    assert.ok(picture.files?.length, `day ${day} picture is posted first`);
    assert.match(text.content, new RegExp(day === 26 ? 'Live calendar closed' : `December ${day} advent challenge`));
  }
  await f.service.run();
  assert.equal(f.sent.length, 52, 'completed live event does not repost old days');
});

test('conversion resumes safely if submission cleanup fails mid-start', async () => {
  const f = fixture();
  f.AdventSubmission.rows.push({ runId:'run-test', day:1, userId:'member', status:'pending' });
  await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T00:01:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  f.advance(60000);
  const deleteMany = f.AdventSubmission.deleteMany;
  let firstAttempt = true;
  f.AdventSubmission.deleteMany = async (...args) => {
    if (firstAttempt) { firstAttempt = false; throw new Error('temporary database issue'); }
    return deleteMany(...args);
  };
  await assert.rejects(f.service.run(), /temporary database issue/);
  assert.equal((await f.api('GET')).data.live.status, 'converting');
  assert.equal(f.AdventSubmission.rows.length, 1);
  await f.service.run();
  assert.equal((await f.api('GET')).data.live.status, 'running');
  assert.equal(f.AdventSubmission.rows.length, 0);
  assert.equal(f.sent.length, 2);
});

test('failed live announcement retries automatically without clearing or duplicating live records', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  f.AdventSubmission.rows.push({ runId:'run-test', day:1, userId:'test-member', status:'approved' });
  await f.api('POST', '/live/schedule', {
    firstPostAt:'2026-12-01T00:01:00.000Z', confirmation:'PROMOTE LIVE CALENDAR',
  });
  f.advance(60000);
  f.sendError = true;
  await f.service.run();
  const failed = await f.api('GET');
  const liveRunId = failed.data.config.liveRunId;
  assert.equal(failed.data.live.status, 'running');
  assert.equal(f.AdventSubmission.rows.length, 0);
  assert.equal(failed.data.announcements[0].status, 'failed');
  assert.equal(failed.data.live.nextDay, 1);
  f.sendError = false;
  await f.service.run();
  const retried = await f.api('GET');
  assert.equal(retried.data.announcements[0].status, 'sent');
  assert.equal(retried.data.live.nextDay, 2);
  assert.equal(f.AdventAnnouncement.rows.filter(row => row.runId === liveRunId && row.day === 1).length, 1);
  assert.equal(f.sent.length, 2);
});

test('admin late proof belongs to the chosen member and day without consuming today', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  await f.api('POST', '/actions', { action: 'advance' });
  await f.message({ commandName: 'adventsubmitadmin', admin: true, userId: 'admin1', day: 1, note: 'Late exception' });
  const late = f.AdventSubmission.rows[0];
  assert.equal(late.userId, 'late-member');
  assert.equal(late.day, 1);
  assert.equal(late.challenge, DEFAULT_CHALLENGES[0]);
  assert.equal(late.status, 'pending');
  assert.equal(late.submittedByAdmin, 'admin1');
  assert.equal(late.note, 'Late exception');
  await f.message({ userId: 'late-member' });
  assert.equal(f.AdventSubmission.rows.length, 2);
  assert.equal(f.AdventSubmission.rows[1].day, 2);
  assert.equal(f.AdventSubmission.rows[1].submittedByAdmin, '');
  await f.message({ commandName: 'adventsubmitadmin', admin: true, day: 1 });
  assert.match(f.replies.at(-1), /already has a pending/);
  assert.equal(f.AdventSubmission.rows.length, 2);
});

test('admin proof validates permissions, channel, opened day, membership and screenshot', async () => {
  const f = fixture();
  const options = { commandName: 'adventsubmitadmin', admin: true };
  await f.message({ ...options, admin: false });
  assert.match(f.replies.at(-1), /Mods only/);
  await f.message(options);
  assert.match(f.replies.at(-1), /already opened/);
  await f.api('POST', '/actions', { action: 'start' });
  for (const day of [0, 2, 26, 1.5]) {
    await f.message({ ...options, day });
    assert.match(f.replies.at(-1), /already opened/);
  }
  await f.message({ ...options, channelId: 'wrong' });
  assert.match(f.replies.at(-1), /selected channel/);
  await f.message({ ...options, missingMember: true });
  assert.match(f.replies.at(-1), /not in this server/);
  await f.message({ ...options, targetBot: true });
  assert.match(f.replies.at(-1), /not a bot/);
  await f.message({ ...options, image: false });
  assert.match(f.replies.at(-1), /Attach a screenshot/);
  assert.equal(f.AdventSubmission.rows.length, 0);
});

test('admins may add late proof during pauses and after closing, without replacing approved proof', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  await f.api('POST', '/actions', { action: 'pause' });
  await f.message({ commandName: 'adventsubmitadmin', admin: true });
  assert.equal(f.AdventSubmission.rows.length, 1);
  f.AdventSubmission.rows[0].status = 'rejected';
  await f.message({ commandName: 'adventsubmitadmin', admin: true, note: 'Replacement after rejection' });
  assert.equal(f.AdventSubmission.rows.length, 1);
  assert.equal(f.AdventSubmission.rows[0].status, 'pending');
  f.AdventSubmission.rows[0].status = 'approved';
  await f.message({ commandName: 'adventsubmitadmin', admin: true });
  assert.match(f.replies.at(-1), /No picture was replaced/);
  assert.equal(f.AdventSubmission.rows[0].status, 'approved');
  await f.api('POST', '/actions', { action: 'resume' });
  f.advance(26 * 86400000);
  await f.message({ commandName: 'adventsubmitadmin', admin: true, day: 25 });
  assert.equal(f.AdventSubmission.rows.at(-1).day, 25);
  await f.message({ userId: 'late-member' });
  assert.match(f.replies.at(-1), /not accepting/);
});

test('all 25 supplied challenges are seeded in their exact order', () => {
  assert.equal(DEFAULT_CHALLENGES.length, 25);
  assert.equal(DEFAULT_CHALLENGES[0], 'tempoross unique (4 rarest)');
  assert.equal(DEFAULT_CHALLENGES[24], 'vale offerings fletching knife');
});

test('broadcast channel choices are limited to sendable text channels in the test server', async () => {
  const f = fixture();
  const state = await f.api('GET');
  assert.deepEqual(state.data.channels.map(channel => channel.id), [
    TEST_CHANNEL_ID, '1572351838823653398', '1572979916637601933', '1572980025450307756',
  ]);
  assert.equal(state.data.config.channelId, TEST_CHANNEL_ID);
  const changed = await f.api('PATCH', '/channel', { channelId:'1572351838823653398' });
  assert.equal(changed.code, 200);
  assert.equal(changed.data.config.channelId, '1572351838823653398');
  assert.equal((await f.api('PATCH', '/channel', { channelId:'1572351838823653399' })).code, 400);
  assert.equal((await f.api('PATCH', '/channel', { channelId:'1572351838823653400' })).code, 400);
  assert.equal((await f.api('PATCH', '/channel', { channelId:'1572351838823653401' })).code, 400);
  assert.equal((await f.api('PATCH', '/channel', { channelId:'not-a-channel' })).code, 400);
  await f.api('POST', '/actions', { action:'start' });
  assert.equal((await f.api('PATCH', '/channel', { channelId:TEST_CHANNEL_ID })).code, 400);
  assert.equal((await f.api('GET')).data.config.channelId, '1572351838823653398');
  assert.equal(f.sent[0].channelId, '1572351838823653398');
  assert.equal(f.AdventAnnouncement.rows[0].channelId, '1572351838823653398');
  await f.message({ channelId:TEST_CHANNEL_ID });
  assert.match(f.replies.at(-1), /selected channel/);
  await f.message({ channelId:'1572351838823653398' });
  assert.equal(f.AdventSubmission.rows[0].sourceChannelId, '1572351838823653398');
});

test('calendar settings still load when Discord channel discovery fails', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  f.AdventTest.rows.push({
    ...defaults(), year:2030, challenges:[...DEFAULT_CHALLENGES], dayDurationSeconds:3600,
    announcementTemplate:'Saved shared challenge template', calendarImages:[{day:1,fileId:'saved-image',size:123}],
  });
  f.channelListError = true;
  const response = await f.api('GET');
  assert.equal(response.code, 200);
  assert.equal(response.data.config.year, 2030);
  assert.equal(response.data.config.dayDurationSeconds, 3600);
  assert.equal(response.data.config.announcementTemplate, 'Saved shared challenge template');
  assert.equal(response.data.config.calendarImages[0].day, 1);
  assert.match(response.data.channelListError, /settings are still available/);
  assert.deepEqual(response.data.channels, []);
});

test('null Discord channel results are ignored without breaking calendar settings', async () => {
  const f = fixture();
  f.channelListContainsNull = true;
  const response = await f.api('GET');
  assert.equal(response.code, 200);
  assert.equal(response.data.channels.length, 4);
  assert.equal(response.data.config.challenges.length, 25);
});

test('UTC day window is inclusive at opening and exclusive at midnight', () => {
  const config = { ...defaults(), state: 'running', startDay: 1, startedAt: new Date(START) };
  assert.equal(clock(config, START).day, 1);
  assert.equal(clock(config, START + 86400000 - 1).day, 1);
  assert.equal(clock(config, START + 86400000).day, 2);
  assert.equal(clock(config, START + 24 * 86400000).day, 25);
  assert.equal(clock(config, START + 25 * 86400000).state, 'completed');
  assert.equal(clock(config, START + 100 * 86400000).day, 26);
});

test('accelerated tests and pause/resume preserve time remaining in the day', () => {
  const config = { ...defaults(), dayDurationSeconds: 60, state: 'running', startDay: 1, startedAt: new Date(START) };
  assert.equal(clock(config, START + 60000).day, 2);
  Object.assign(config, actionUpdate(config, 'pause', START + 20000));
  assert.equal(clock(config, START + 120000).day, 1);
  Object.assign(config, actionUpdate(config, 'resume', START + 120000));
  assert.equal(clock(config, START + 159999).day, 1);
  assert.equal(clock(config, START + 160000).day, 2);
});

test('invalid state transitions, dates, clocks and challenge values are rejected', () => {
  assert.throws(() => actionUpdate(defaults(), 'advance'), /Start/);
  assert.throws(() => actionUpdate(defaults(), 'resume'), /paused/);
  assert.throws(() => settingsInput({ year: 2025 }, defaults()), /Year/);
  assert.throws(() => settingsInput({ dayDurationSeconds: 59 }, defaults()), /60/);
  assert.throws(() => settingsInput({ dayDurationSeconds: 86401 }, defaults()), /60/);
  assert.throws(() => challengeText('  '), /1–1000/);
  assert.throws(() => challengeText('a'.repeat(1001)), /1–1000/);
  assert.throws(() => assertAccepting(defaults(), { channelId: 'live' }), /selected channel/);
  assert.throws(() => assertAccepting(defaults(), { channelId: TEST_CHANNEL_ID }), /not accepting/);
});

test('calendar renders a valid PNG with closed, partial and full calendars', () => {
  for (const opened of [0, 1, 25]) {
    const png = renderCalendar(defaults(), { opened, day: opened });
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 1120);
  }
});

test('first read seeds idle test config and does not send any Discord messages', async () => {
  const f = fixture();
  await f.service.init();
  const response = await f.api('GET');
  assert.equal(response.code, 200);
  assert.equal(response.data.config.channelId, TEST_CHANNEL_ID);
  assert.equal(response.data.run.state, 'idle');
  assert.equal(response.data.config.challenges.length, 25);
  assert.equal(f.sent.length, 0);
});

test('dashboard snapshot adds the linked RSN without changing stored proof submissions', async () => {
  const f = fixture();
  f.AdventSubmission.rows.push({
    runId: 'run-test', day: 1, userId: 'member1', username: 'DiscordName',
    proofUrl: 'https://cdn.discordapp.com/proof.png', status: 'approved',
  });
  f.identityByUserId.set('member1', {
    rsn: 'Actual RuneScape Name', discordName: 'CurrentDiscordName',
  });
  const response = await f.api('GET');
  assert.equal(response.code, 200);
  assert.equal(response.data.submissions[0].rsn, 'Actual RuneScape Name');
  assert.equal(response.data.submissions[0].discordName, 'CurrentDiscordName');
  assert.equal(response.data.submissions[0].username, 'DiscordName');
  assert.equal(f.AdventSubmission.rows[0].rsn, undefined);
});

test('challenge edits persist, settings validate and locked moderator edits do not apply', async () => {
  const f = fixture();
  assert.equal((await f.api('PATCH', '/challenges/3', { text: 'Edited boss challenge' })).code, 200);
  assert.equal((await f.api('GET')).data.config.challenges[2], 'Edited boss challenge');
  assert.equal((await f.api('PATCH', '', { year: 2027, dayDurationSeconds: 60 })).code, 200);
  assert.equal((await f.api('PATCH', '/challenges/26', { text: 'bad' })).code, 400);
  f.blocked = true;
  assert.equal((await f.api('PATCH', '/challenges/3', { text: 'not allowed' }, 'mod')).code, 403);
  assert.equal((await f.api('GET')).data.config.challenges[2], 'Edited boss challenge');
});

test('Discord approval uses the same advent records and rejects duplicate or archived submissions', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action:'start' });
  await f.message();
  let state = (await f.api('GET')).data;
  const id = state.submissions[0]._id;
  await f.service.approveSubmission(id,'Discord staff');
  state = (await f.api('GET')).data;
  assert.equal(state.submissions[0].status,'approved');
  assert.equal(state.submissions[0].reviewedBy,'Discord staff');
  await assert.rejects(f.service.approveSubmission(id,'Other staff'),/already reviewed/);
  await f.api('POST', '/actions', { action:'reset', confirmation:'RESET TEST' });
  await assert.rejects(f.service.approveSubmission(id,'Discord staff'),/old advent test/);
});

test('full announcement edits persist, replace all wording and survive reset', async () => {
  const f = fixture();
  const text = '**My own heading {day}**\nRules I wrote: {challenge}\nDeadline {closes}, duration {duration}.';
  const saved = await f.api('PATCH', '/messages/daily', { text });
  assert.equal(saved.code, 200);
  assert.equal((await f.api('GET')).data.config.announcementTemplate, text);
  await f.api('POST', '/actions', { action: 'start' });
  assert.match(f.sent[1].content, /My own heading 1/);
  assert.match(f.sent[1].content, /tempoross/);
  assert.match(f.sent[1].content, /<t:\d+:F>/);
  assert.doesNotMatch(f.sent[1].content, /Staff will review|Use.*adventsubmit/);
  assert.equal(f.sent[0].embeds, undefined);
  assert.equal(f.sent[1].embeds, undefined);
  assert.deepEqual(f.sent[0].allowedMentions, { parse: [] });
  const sentCount = f.sent.length;
  await f.api('PATCH', '/messages/daily', { text: 'New text for future posts' });
  await f.service.run();
  assert.equal(f.sent.length, sentCount, 'Edits must not repost already sent messages');
  await f.api('POST', '/actions', { action: 'reset', confirmation: 'RESET TEST' });
  assert.equal((await f.api('GET')).data.config.announcementTemplate, 'New text for future posts');
});

test('one shared daily template fills in each day and challenge', async () => {
  const f = fixture();
  await f.api('PATCH', '/messages/daily', { text:'Day {day}: {challenge}; ends {closes}; {duration}s.' });
  await f.api('POST', '/actions', { action:'start' });
  assert.match(f.sent[1].content, /Day 1: tempoross unique \(4 rarest\); ends <t:\d+:F>; 86400s\./);
  await f.api('POST', '/actions', { action:'advance' });
  assert.match(f.sent[3].content, /Day 2: tormented demons claws\/synapse; ends <t:\d+:F>; 86400s\./);
  assert.equal((await f.api('GET')).data.config.announcementTemplate,
    'Day {day}: {challenge}; ends {closes}; {duration}s.');
});

test('shared announcement template validates permissions, expansion and separate closing message', async () => {
  const f = fixture();
  assert.equal((await f.api('GET')).data.config.announcementTemplate, defaultAnnouncement(1));
  assert.equal((await f.api('PATCH', '/messages/daily', { text:' ' })).code, 400);
  assert.equal((await f.api('PATCH', '/messages/daily', { text:'a'.repeat(4001) })).code, 400);
  assert.equal((await f.api('PATCH', '/messages/daily', { text:'{challenge}'.repeat(200) })).code, 400);
  assert.equal((await f.api('PATCH', '/messages/daily', { text:'bad' }, 'member')).code, 403);
  f.blocked = true;
  assert.equal((await f.api('PATCH', '/messages/daily', { text:'locked' }, 'mod')).code, 403);
  f.blocked = false;
  assert.equal((await f.api('PATCH', '/messages/closing', { text:'**Our closing celebration!**' })).code, 200);
  await f.api('POST', '/actions', { action:'start' });
  f.advance(25 * 86400000);
  await f.service.run();
  assert.equal(f.sent.at(-1).content, '**Our closing celebration!**');
  assert.equal((await f.api('GET')).data.config.announcementClosingMessage, '**Our closing celebration!**');
});

test('start posts a standalone calendar picture first, then challenge text without embeds or mentions', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].files, undefined);
  assert.equal(f.sent[0].content, undefined);
  assert.equal(f.sent[0].files.length, 1);
  assert.ok(f.sent.every(message => !message.embeds));
  assert.match(f.sent[1].content, /tempoross/);
  assert.match(f.sent[1].content, /\/adventsubmit/);
  assert.doesNotMatch(f.sent[1].content, /tormented|vale offerings/);
  assert.deepEqual(f.sent[0].allowedMentions, { parse: [] });
  await f.service.run();
  await f.api('POST', '/actions', { action: 'announce' });
  assert.equal(f.sent.length, 2);
  assert.equal((await f.api('PATCH', '', { year: 2028 })).code, 400);
});

test('rollover sends the next challenge and completion closes day 25 submissions', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  f.advance(86400000);
  await f.service.run();
  assert.match(f.sent[3].content, /tormented/);
  f.advance(24 * 86400000);
  await f.service.run();
  assert.match(f.sent[5].content, /complete/);
  assert.equal((await f.api('GET')).data.run.opened, 25);
  await f.message();
  assert.match(f.replies.at(-1), /not accepting/);
});

test('screenshot submission supports review, daily duplicates and rejected resubmissions', async () => {
  const f = fixture();
  await f.message();
  assert.match(f.replies.at(-1), /not accepting/);
  await f.api('POST', '/actions', { action: 'start' });
  await f.message({ image: false });
  assert.match(f.replies.at(-1), /Attach a screenshot/);
  await f.message({ contentType: 'application/pdf' });
  assert.match(f.replies.at(-1), /Attach a screenshot/);
  await f.message({ note: 'My daily proof' });
  assert.match(f.replies.at(-1), /submitted/);
  assert.equal(f.AdventSubmission.rows[0].note, 'My daily proof');
  assert.equal(f.AdventSubmission.rows[0].messageId, 'saved-proof-message');
  assert.equal(f.AdventSubmission.rows[0].attachmentId, 'saved-proof');
  await f.message();
  assert.match(f.replies.at(-1), /already have/);
  const id = f.AdventSubmission.rows[0]._id;
  await f.api('POST', `/submissions/${id}/review`, { status: 'rejected', note: 'Wrong drop' });
  await f.message();
  assert.equal(f.AdventSubmission.rows[0].status, 'pending');
  assert.equal(f.AdventSubmission.rows[0].reviewNote, '');
  await f.api('POST', `/submissions/${id}/review`, { status: 'approved' });
  await f.message();
  assert.match(f.replies.at(-1), /already have/);
  assert.equal((await f.api('POST', `/submissions/${id}/review`, { status: 'rejected' })).code, 400);
});

test('next day accepts a separate submission and paused tests reject pictures', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  await f.message();
  await f.api('POST', '/actions', { action: 'pause' });
  await f.message({ userId: 'member2' });
  assert.match(f.replies.at(-1), /not accepting/);
  await f.api('POST', '/actions', { action: 'advance' });
  await f.message();
  assert.deepEqual(f.AdventSubmission.rows.map(row => row.day), [1, 2]);
});

test('test channel isolation applies to messages and all outbound announcements', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  await f.message({ channelId: 'live-channel' });
  assert.match(f.replies.at(-1), /selected channel/);
  assert.equal(f.AdventSubmission.rows.length, 0);
  assert.equal((await f.api('POST', '/actions', { action: 'go-live' })).code, 400);
  assert.equal((await f.api('POST', '/actions', { action: 'advance' }, 'member')).code, 403);
});

test('reset archives instead of deleting and keeps edited challenges', async () => {
  const f = fixture();
  await f.api('PATCH', '/challenges/1', { text: 'My custom challenge' });
  await f.api('POST', '/actions', { action: 'start' });
  await f.message();
  const firstRun = (await f.api('GET')).data.run.id;
  assert.equal((await f.api('POST', '/actions', { action: 'reset' })).code, 400);
  const response = await f.api('POST', '/actions', { action: 'reset', confirmation: 'RESET TEST' });
  assert.notEqual(response.data.run.id, firstRun);
  assert.equal(response.data.run.state, 'idle');
  assert.equal(response.data.config.challenges[0], 'My custom challenge');
  assert.equal(response.data.submissions.length, 0);
  assert.equal(f.AdventSubmission.rows.length, 1);
});

test('restart recovery deduplicates a delivered announcement with an expired claim', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action: 'start' });
  Object.assign(f.AdventAnnouncement.rows[0], { status: 'sending', leaseUntil: new Date(START - 1000),
    messageId: '', imageMessageId: '', textMessageIds: [] });
  await f.service.run();
  assert.equal(f.sent.length, 2);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'sent');
  assert.equal(f.AdventAnnouncement.rows[0].messageId, 'sent-1');
});

test('long announcement text is split safely after the standalone image', async () => {
  const f = fixture();
  const text = 'a'.repeat(1999) + '😀' + 'b'.repeat(1999);
  const chunks = splitAnnouncement(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 2000));
  assert.ok(chunks.every(chunk => !/[\uD800-\uDBFF]$/.test(chunk)));
  assert.equal(splitAnnouncement('Message' + ' '.repeat(4000)).map(chunk => chunk.trim()).join(''), 'Message');
  await f.api('PATCH', '/messages/daily', { text });
  await f.api('POST', '/actions', { action:'start' });
  assert.equal(f.sent.length, chunks.length + 1);
  assert.equal(f.sent.slice(1).map(message => message.content).join(''), text);
  assert.equal(f.sent[0].files.length, 1);
  assert.ok(f.sent.every(message => !message.embeds));
});

test('failed image upload prevents text posting and retries keep the original wording', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  await f.api('PATCH', '/messages/daily', { text:'The original message' });
  f.imageSendError = true;
  await f.api('POST', '/actions', { action:'start' });
  assert.equal(f.sent.length, 0);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'failed');
  await f.api('PATCH', '/messages/daily', { text:'Edited after partial delivery' });
  f.imageSendError = false;
  await f.service.run();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].content, 'The original message');
  assert.equal(f.sent[0].files.length, 1);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'sent');
});

test('restart after text delivery but before its ID is saved recovers without repeating the text', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  const original = f.AdventAnnouncement.updateOne;
  let failed = false;
  f.AdventAnnouncement.updateOne = async (query, update) => {
    if (!failed && update.$set.textMessageIds) {
      failed = true; throw new Error('Temporary database failure after posting');
    }
    return original(query, update);
  };
  await f.api('POST', '/actions', { action:'start' });
  assert.equal(f.sent.length, 2);
  f.sent[1].nonce = undefined; // REST history need not include Discord nonces.
  f.advance(180000);
  await f.service.run();
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].files.length, 1);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'sent');
});

test('failed challenge text retries after the saved picture without posting the picture again', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  f.textSendError = true;
  await f.api('POST', '/actions', {action:'start'});
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].files.length, 1);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'failed');
  f.textSendError = false;
  await f.service.run();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].content, /tempoross/);
  assert.equal(f.AdventAnnouncement.rows[0].status, 'sent');
  await f.service.run();
  assert.equal(f.sent.length, 2);
});

test('legacy embedded announcements are recovered without sending replacement messages', async () => {
  const f = fixture();
  await f.api('POST', '/actions', { action:'start' });
  const row = f.AdventAnnouncement.rows[0];
  f.sent.splice(0, f.sent.length, {id:'legacy',author:{id:'bot'},embeds:[{footer:{text:`advent-test:${row.runId}:1`}}]});
  Object.assign(row, {status:'failed',messageId:'',imageMessageId:'',textMessageIds:[]});
  await f.service.run();
  assert.equal(f.sent.length, 1);
  assert.equal(row.messageId, 'legacy');
  assert.equal(row.status, 'sent');
});

test('failed announcements stay visible and retry successfully without losing the test day', async t => {
  t.mock.method(console, 'error', () => {});
  const f = fixture();
  f.sendError = true;
  const start = await f.api('POST', '/actions', { action: 'start' });
  assert.equal(start.data.run.day, 1);
  assert.equal(start.data.announcements[0].status, 'failed');
  assert.match(start.data.announcements[0].error, /permissions/);
  f.sendError = false;
  await f.service.run();
  assert.equal(f.sent.length, 2);
  assert.equal((await f.api('GET')).data.announcements[0].status, 'sent');
});

test('simultaneous starts and submission attempts cannot produce duplicates', async () => {
  const f = fixture();
  const starts = await Promise.all([f.api('POST', '/actions', { action: 'start' }), f.api('POST', '/actions', { action: 'start' })]);
  assert.deepEqual(starts.map(item => item.code), [200, 400]);
  await Promise.all([f.message(), f.message()]);
  assert.equal(f.AdventSubmission.rows.length, 1);
  assert.equal(f.sent.length, 2);
});

test('dashboard contract and protected bot integration remain wired', () => {
  const html = fs.readFileSync(`${__dirname}/dashboard.html`, 'utf8');
  const bot = fs.readFileSync(`${__dirname}/bot.js`, 'utf8');
  for (const fragment of ['section-advent', '/api/advent/test', 'saveAdventChallenge', 'reviewAdventSubmission', 'RESET TEST']) {
    assert.ok(html.includes(fragment), fragment);
  }
  assert.match(html, /Live broadcast and submission channels saved/);
  assert.match(html, /Already-posted messages stay unchanged/);
  assert.match(html, /Daily challenge broadcast channel/);
  assert.match(html, /Picture submission channel/);
  assert.doesNotMatch(html, /\bselectedChannel\b/);
  assert.match(html, /addEventListener\('change', event => \{\s*event\.currentTarget\.dataset\.dirty = 'true';\s*renderAdvent\(\);/);
  assert.ok(bot.indexOf('const authUser = checkAuth(req)') < bot.indexOf('await adventService.handleApi'));
  assert.match(bot, /adventService\.handleCommand\(interaction\)/);
  assert.match(bot, /setName\('adventsubmit'\)/);
  assert.match(bot, /setName\('screenshot'\).*setRequired\(true\)/);
  assert.doesNotMatch(bot, /adventService\.handleMessage/);
  assert.match(bot, /adventService\.init\(\)/);
});

test('custom images cover closed stage and every day, persist across resets and feed announcements', async () => {
  const f = fixture();
  const png = createCanvas(32, 24).toBuffer('image/png');
  const normalized = await normalizePng(png);
  for (let day = 0; day <= 25; day++) {
    assert.equal((await f.api('POST', `/images/${day}`, png)).code, 200);
  }
  assert.equal((await f.api('GET')).data.config.calendarImages.length, 26);
  assert.equal(f.imageFiles.size, 26);
  assert.deepEqual((await f.api('GET', '/calendar.png?day=0')).bytes, normalized);
  assert.deepEqual((await f.api('GET', '/calendar.png?day=25')).bytes, normalized);
  await f.api('POST', '/actions', { action: 'start' });
  assert.deepEqual(f.sent[0].files[0].attachment, normalized);
  await f.api('POST', '/actions', { action: 'reset', confirmation: 'RESET TEST' });
  assert.equal((await f.api('GET')).data.config.calendarImages.length, 26);
});

test('replacing or removing custom pictures cleans up storage and restores generated fallback', async () => {
  const f = fixture();
  const png = createCanvas(32, 24).toBuffer('image/png');
  await f.api('POST', '/images/1', png);
  const originalId = [...f.imageFiles.keys()][0];
  await f.api('POST', '/images/1', png);
  assert.equal(f.imageFiles.has(originalId), false);
  assert.equal(f.imageFiles.size, 1);
  await f.api('DELETE', '/images/1');
  assert.equal(f.imageFiles.size, 0);
  const result = await f.api('GET', '/calendar.png?day=1');
  assert.equal(result.bytes.readUInt32BE(16), 1200);
  assert.equal((await f.api('GET')).data.config.calendarImages.length, 0);
});

test('JPG stays byte-identical through validation, replacement, preview and Discord delivery', async () => {
  const f = fixture();
  const png = createCanvas(32, 24).toBuffer('image/png');
  const jpg = createCanvas(32, 24).toBuffer('image/jpeg', 85);
  const normalized = await normalizeCalendarImage(jpg);
  assert.equal(normalized.contentType, 'image/jpeg');
  assert.equal(normalized.extension, 'jpg');
  assert.deepEqual(normalized.bytes, jpg);
  await f.api('POST', '/images/1', png);
  const previous = [...f.imageFiles.keys()][0];
  const saved = await f.api('POST', '/images/1', jpg);
  assert.equal(saved.code, 200);
  assert.equal(saved.data.config.calendarImages[0].contentType, 'image/jpeg');
  assert.equal(f.imageFiles.has(previous), false);
  assert.equal(f.imageFiles.size, 1);
  const preview = await f.api('GET', '/calendar.png?day=1');
  assert.equal(preview.headers['Content-Type'], 'image/jpeg');
  assert.deepEqual(preview.bytes, jpg);
  await f.api('POST', '/actions', {action:'start'});
  assert.ok(f.sent[0].files[0].name.endsWith('.jpg'));
  assert.deepEqual(f.sent[0].files[0].attachment, jpg);
  assert.equal((await f.api('POST', '/images/1', png)).code, 200);
  assert.equal((await f.api('GET', '/calendar.png?day=1')).headers['Content-Type'], 'image/png');
  assert.equal(f.imageFiles.size, 1);
});

test('bad JPG uploads fail validation without changing the saved picture', async () => {
  const f = fixture();
  const jpg = createCanvas(32, 24).toBuffer('image/jpeg', 85);
  await f.api('POST', '/images/1', jpg);
  const previous = [...f.imageFiles.keys()][0];
  const truncated = jpg.subarray(0, 50);
  assert.equal((await f.api('POST', '/images/1', truncated)).code, 400);
  const badScan = Buffer.from(jpg);
  const scan = badScan.indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(scan > 0);
  assert.equal((await f.api('POST', '/images/1', badScan.subarray(0, scan))).code, 400);
  const large = Buffer.from(jpg);
  const frame = [0xc0,0xc1,0xc2].map(marker=>large.indexOf(Buffer.from([0xff,marker]))).find(offset=>offset >= 0);
  large.writeUInt16BE(5000, frame + 7);
  await assert.rejects(normalizeCalendarImage(large), /4096/);
  assert.equal((await f.api('POST', '/images/1', large)).code, 400);
  assert.equal(f.imageFiles.has(previous), true);
  assert.equal(f.imageFiles.size, 1);
  assert.deepEqual((await f.api('GET', '/calendar.png?day=1')).bytes, jpg);
});

test('image endpoints reject invalid slots, malformed data and locked or non-staff uploads', async () => {
  const f = fixture();
  const png = createCanvas(32, 24).toBuffer('image/png');
  assert.equal((await f.api('POST', '/images/26', png)).code, 400);
  assert.equal((await f.api('GET', '/calendar.png?day=26')).code, 400);
  assert.equal((await f.api('POST', '/images/0', Buffer.from('not png'))).code, 400);
  assert.equal((await f.api('POST', '/images/0', png, 'member')).code, 403);
  f.blocked = true;
  assert.equal((await f.api('POST', '/images/0', png, 'mod')).code, 403);
  assert.equal(f.imageFiles.size, 0);
});

test('upload limits check both declared and actual bytes, dimensions and decoded PNG validity', async () => {
  const png = createCanvas(32, 24).toBuffer('image/png');
  assert.equal((await normalizePng(png)).readUInt32BE(16), 32);
  assert.equal(MAX_IMAGE_BYTES, 10 * 1024 * 1024);
  await assert.rejects(normalizePng(Buffer.alloc(MAX_IMAGE_BYTES + 1)), /10 MB/);
  const huge = Buffer.from(png);
  huge.writeUInt32BE(100000, 16);
  await assert.rejects(normalizePng(huge), /4096/);
  const corrupt = Buffer.from(png);
  corrupt.fill(0, 33);
  await assert.rejects(normalizePng(corrupt), /decoded/);
  assert.throws(() => readImageBody({ headers: { 'content-type': 'image/svg+xml' } }), /image\/png/);
  assert.throws(() => readImageBody({ headers: { 'content-type': 'image/png', 'content-length': MAX_IMAGE_BYTES + 1 } }), /10 MB/);
  const stream = Object.assign(Readable.from([Buffer.alloc(MAX_IMAGE_BYTES), Buffer.alloc(1)]), { headers: { 'content-type': 'image/png' } });
  await assert.rejects(readImageBody(stream), /10 MB/);
});

test('image uploads accept PNGs between the former 5 MB and new 10 MB limits', async () => {
  const { PNG } = require('pngjs');
  const { randomFillSync } = require('node:crypto');
  const image = new PNG({ width: 1300, height: 1300 });
  randomFillSync(image.data);
  const bytes = PNG.sync.write(image);
  assert.ok(bytes.length > 5 * 1024 * 1024);
  assert.ok(bytes.length < MAX_IMAGE_BYTES);
  const f = fixture();
  const result = await f.api('POST', '/images/1', bytes);
  assert.equal(result.code, 200);
  assert.equal(f.imageFiles.size, 1);
});
