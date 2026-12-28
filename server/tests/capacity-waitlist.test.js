// US-11／AFR-03 名額與候補機制
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateEventData, updateEvent, getEventById, mockEvents } = require('../event-service');
const {
  registerForEvent,
  cancelMyRegistration,
  getMyRegistrations,
  getEventRegistrations,
  mockRegistrations,
  mockUsers
} = require('../registration-service');
const { setMailer } = require('../waitlist');
const { createRegisterForEventHandler, createCancelRegistrationHandler } = require('../index');

// US-03 起報名須在公開且開放期間內：活動以「現在」為基準，報名中、尚未開始
const hours = h => new Date(Date.now() + h * 3600e3).toISOString();
const base = {
  title: '名額測試', description: '測試', organizer: '測試社團', location: '電資大樓 302', category: 'lecture',
  starts_at: hours(48), ends_at: hours(50),
  registration_opens_at: hours(-24), registration_closes_at: hours(24)
};
// SQL 路徑鎖定活動列時回傳的欄位（公開、報名中）
const openEvent = {
  is_published: true,
  registration_opens_at: new Date(base.registration_opens_at),
  registration_closes_at: new Date(base.registration_closes_at),
  starts_at: new Date(base.starts_at)
};
const manager = { id: 10, role: 'event_manager' };

function response() {
  return {
    statusCode: 200, body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function transactionDatabase(responses) {
  const calls = [];
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return {};
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (!next) throw new Error(`unexpected query: ${text}`);
      return next;
    },
    release() { calls.push({ text: 'RELEASE' }); }
  };
  return { calls, database: { async connect() { return client; } } };
}

function captureMail() {
  const sent = [];
  setMailer(async message => { sent.push(message); });
  return sent;
}

test('capacity 驗證：選填，須為 1–100000 的整數', () => {
  assert.equal(validateEventData(base).capacity, null);
  assert.equal(validateEventData({ ...base, capacity: null }).capacity, null);
  assert.equal(validateEventData({ ...base, capacity: 30 }).capacity, 30);
  for (const capacity of [0, -1, 1.5, '10', 100001, true]) {
    assert.throws(() => validateEventData({ ...base, capacity }), { statusCode: 400 }, String(capacity));
  }
});

test('模擬資料：額滿轉候補、依序遞補並通知，名額欄位正確', async t => {
  process.env.USE_MOCK_DB = 'true';
  const sent = captureMail();
  t.after(() => {
    delete process.env.USE_MOCK_DB;
    mockEvents.length = 0; mockRegistrations.length = 0; mockUsers.length = 0;
  });
  mockUsers.push({ ...manager });
  for (const id of [1, 2, 3, 4]) {
    mockUsers.push({ id, role: 'user', name: `U${id}`, email: `u${id}@mail.ntou.edu.tw`, email_verified_at: '2026-11-01T00:00:00Z' });
  }
  mockEvents.push({ id: 201, ...base, manager_id: manager.id, is_published: true, capacity: 2 });

  const r1 = await registerForEvent(1, 201);
  const r2 = await registerForEvent(2, 201);
  const r3 = await registerForEvent(3, 201);
  const r4 = await registerForEvent(4, 201);
  assert.deepEqual([r1.status, r2.status, r3.status, r4.status], ['registered', 'registered', 'waitlisted', 'waitlisted']);
  assert.equal(r3.waitlist_position, 1);
  assert.equal(r4.waitlist_position, 2);
  await assert.rejects(registerForEvent(3, 201), { statusCode: 409, message: '您已在此活動的候補名單中，請勿重複報名' });

  let event = await getEventById(201);
  assert.deepEqual([event.capacity, event.registered_count, event.waitlist_count, event.remaining_spots], [2, 2, 2, 0]);

  // 取消候補不遞補任何人
  const cancelledWait = await cancelMyRegistration(4, r4.id);
  assert.equal(cancelledWait.previous_status, 'waitlisted');
  assert.equal(sent.length, 0);

  // 正式報名者取消 → 第一順位候補者遞補並收到通知
  await cancelMyRegistration(1, r1.id);
  const mine = (await getMyRegistrations(3)).data[0];
  assert.equal(mine.status, 'registered');
  assert.ok(mine.promoted_at);
  assert.deepEqual(mine.event, {
    title: base.title, location: base.location, starts_at: base.starts_at, ends_at: base.ends_at,
    is_published: true, description: base.description
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'u3@mail.ntou.edu.tw');
  assert.match(sent[0].subject, /候補遞補成功/);

  const roster = await getEventRegistrations(201, manager);
  assert.deepEqual([roster.capacity, roster.registered_count, roster.waitlist_count], [2, 2, 0]);

  // 名額不可低於目前正式人數；調高後自動遞補
  await assert.rejects(updateEvent(201, { ...base, is_published: true, capacity: 1 }, manager), { statusCode: 409 });
  await registerForEvent(4, 201); // 重新報名 → 候補第 1 順位
  await updateEvent(201, { ...base, is_published: true, capacity: 3 }, manager);
  event = await getEventById(201);
  assert.deepEqual([event.registered_count, event.waitlist_count, event.remaining_spots], [3, 0, 0]);
  assert.equal(sent.at(-1).to, 'u4@mail.ntou.edu.tw');

  // 改為不限名額：之後都直接正式報名
  await updateEvent(201, { ...base, is_published: true, capacity: null }, manager);
  assert.equal((await registerForEvent(1, 201)).status, 'registered');
});

test('SQL：額滿時鎖定活動列後寫入候補並回傳順位', async () => {
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ email_verified_at: new Date() }] },
    { rowCount: 1, rows: [{ ...openEvent, capacity: 2 }] },
    { rowCount: 1, rows: [{ registered_count: 2, mine: null }] },
    { rowCount: 1, rows: [{ id: 9, user_id: 7, event_id: 101, status: 'waitlisted', registered_at: new Date() }] },
    { rowCount: 1, rows: [{ position: 3 }] }
  ]);
  const result = await registerForEvent(7, 101, fixture.database);
  assert.equal(result.status, 'waitlisted');
  assert.equal(result.waitlist_position, 3);
  assert.match(fixture.calls[2].text, /FOR UPDATE/);
  const insert = fixture.calls.find(call => /INSERT INTO registrations/.test(call.text));
  assert.equal(insert.values[2], 'waitlisted');
  assert.match(insert.text, /clock_timestamp\(\)/);
  assert.equal(fixture.calls.at(-2).text, 'COMMIT');
});

test('SQL：已有候補紀錄再報名回傳 409 且不寫入', async () => {
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ email_verified_at: new Date() }] },
    { rowCount: 1, rows: [{ ...openEvent, capacity: 2 }] },
    { rowCount: 1, rows: [{ registered_count: 2, mine: 'waitlisted' }] }
  ]);
  await assert.rejects(registerForEvent(7, 101, fixture.database),
    { statusCode: 409, message: '您已在此活動的候補名單中，請勿重複報名' });
  assert.ok(!fixture.calls.some(call => /INSERT/.test(call.text)));
  assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
});

test('SQL：正式報名者取消後在同一交易遞補，提交後才寄通知', async () => {
  const sent = captureMail();
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ event_id: 101 }] },
    { rowCount: 1, rows: [openEvent] },
    { rowCount: 1, rows: [{ status: 'registered' }] },
    { rowCount: 1, rows: [{ id: 501, user_id: 7, event_id: 101, status: 'cancelled', registered_at: new Date() }] },
    { rowCount: 1, rows: [{ id: 502 }] },
    { rowCount: 1, rows: [{ registration_id: 502, user_id: 8, email: 'next@mail.ntou.edu.tw', name: '候補者',
      event_id: 101, title: '海洋講座', location: 'A101', starts_at: new Date('2030-01-01T10:00:00Z') }] }
  ]);
  setMailer(async message => {
    // 寄信時交易必須已提交
    assert.ok(fixture.calls.some(call => call.text === 'COMMIT'));
    sent.push(message);
  });
  const result = await cancelMyRegistration(7, 501, fixture.database);
  assert.equal(result.previous_status, 'registered');
  const order = fixture.calls.map(call => call.text);
  assert.ok(order.findIndex(text => /FROM events WHERE id = \$1 FOR UPDATE/.test(text)) <
    order.findIndex(text => /UPDATE registrations\s+SET status = 'cancelled'/.test(text)), '先鎖活動再更新');
  assert.ok(order.some(text => /promoted_at = clock_timestamp/.test(text)));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'next@mail.ntou.edu.tw');
});

test('SQL：通知寄送失敗不影響已提交的取消與遞補', async () => {
  setMailer(async () => { throw new Error('smtp down'); });
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ event_id: 101 }] },
    { rowCount: 1, rows: [openEvent] },
    { rowCount: 1, rows: [{ status: 'registered' }] },
    { rowCount: 1, rows: [{ id: 501, user_id: 7, event_id: 101, status: 'cancelled', registered_at: new Date() }] },
    { rowCount: 1, rows: [{ id: 502 }] },
    { rowCount: 1, rows: [{ registration_id: 502, email: 'x@mail.ntou.edu.tw', title: 'T', location: 'L', starts_at: new Date() }] }
  ]);
  const original = console.error;
  console.error = () => {};
  try {
    const result = await cancelMyRegistration(7, 501, fixture.database);
    assert.equal(result.status, 'cancelled');
  } finally {
    console.error = original;
  }
});

test('SQL：名額調低到少於正式人數回傳 409 並回滾，不更新活動', async () => {
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ id: 101, manager_id: manager.id }] },
    { rowCount: 1, rows: [{ registered: 5 }] }
  ]);
  await assert.rejects(updateEvent(101, { ...base, capacity: 3 }, manager, fixture.database),
    { statusCode: 409, message: '名額上限不可少於目前正式報名人數（5 人）' });
  assert.ok(!fixture.calls.some(call => /UPDATE events/.test(call.text)));
  assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
});

test('SQL：修改活動在同一交易內遞補空出的名額', async () => {
  captureMail();
  const fixture = transactionDatabase([
    // US-09：鎖定活動時一併讀出修改前的名稱、時間、地點；只改名額不觸發異動通知
    { rowCount: 1, rows: [{ id: 101, manager_id: manager.id, ...base }] },
    { rowCount: 1, rows: [{ registered: 2 }] },
    { rowCount: 1, rows: [{ id: 101, ...base, capacity: 4, is_published: false, created_at: new Date(), manager_id: manager.id }] },
    { rowCount: 0, rows: [] }
  ]);
  const event = await updateEvent(101, { ...base, capacity: 4 }, manager, fixture.database);
  assert.equal(event.capacity, 4);
  const update = fixture.calls.find(call => /UPDATE events/.test(call.text));
  assert.equal(update.values[9], 4);
  assert.match(fixture.calls[1].text, /FOR UPDATE/);
  assert.ok(fixture.calls.some(call => /promoted_at = clock_timestamp/.test(call.text)));
  assert.equal(fixture.calls.at(-2).text, 'COMMIT');
});

test('API 訊息：候補與一般報名、取消候補與取消報名', async () => {
  const waitRes = response();
  await createRegisterForEventHandler(async () => ({ id: 1, status: 'waitlisted', waitlist_position: 2 }))(
    { user: { id: 7 }, params: { id: '101' } }, waitRes);
  assert.equal(waitRes.statusCode, 201);
  assert.equal(waitRes.body.message, '活動名額已滿，已加入候補名單（第 2 順位）');

  const cancelRes = response();
  await createCancelRegistrationHandler(async () => ({ id: 1, status: 'cancelled', previous_status: 'waitlisted' }))(
    { user: { id: 7 }, params: { id: '1' } }, cancelRes);
  assert.equal(cancelRes.body.message, '已取消候補');
});
