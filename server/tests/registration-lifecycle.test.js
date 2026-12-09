const test = require('node:test');
const assert = require('node:assert/strict');
const {
  registerForEvent,
  cancelMyRegistration
} = require('../registration-service');
const {
  createRegisterForEventHandler,
  createCancelRegistrationHandler
} = require('../index');

const opensAt = Date.parse('2026-11-16T08:00:00Z');
const closesAt = Date.parse('2026-11-16T09:00:00Z');
const startsAt = Date.parse('2026-11-16T10:00:00Z');
const publishedEvent = {
  is_published: true,
  registration_opens_at: new Date(opensAt),
  registration_closes_at: new Date(closesAt),
  starts_at: new Date(startsAt)
};
const verifiedMember = { rows: [{ email_verified_at: new Date('2026-11-01T00:00:00Z') }] };

function response() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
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
      return next;
    },
    release() {
      calls.push({ text: 'RELEASE' });
    }
  };
  return {
    calls,
    database: {
      async connect() {
        return client;
      }
    }
  };
}

test('US-03：已公開活動在報名開放當下可報名', async t => {
  t.mock.method(Date, 'now', () => opensAt);
  const fixture = transactionDatabase([
    verifiedMember,
    { rows: [{ ...publishedEvent, capacity: null }] }, // US-03 期間 + US-11 不限名額
    { rows: [{ registered_count: 0, mine: null }] },
    {
      rowCount: 1,
      rows: [{
        id: 501,
        user_id: 7,
        event_id: 101,
        status: 'registered',
        registered_at: new Date(opensAt)
      }]
    }
  ]);

  const result = await registerForEvent(7, 101, fixture.database);

  assert.equal(result.status, 'registered');
  assert.equal(result.user_id, 7);
  assert.equal(result.event_id, 101);
  assert.equal(fixture.calls[0].text, 'BEGIN');
  assert.match(fixture.calls[1].text, /email_verified_at.*FOR SHARE/);
  assert.match(fixture.calls[2].text, /FROM events WHERE id = \$1 FOR UPDATE/);
  assert.match(fixture.calls[2].text, /is_published/);
  assert.match(fixture.calls[4].text, /INSERT INTO registrations/);
  assert.equal(fixture.calls[4].values[2], 'registered');
  assert.equal(fixture.calls[5].text, 'COMMIT');
  assert.equal(fixture.calls.at(-1).text, 'RELEASE');
});

test('US-03：重複有效報名回傳 409 並回滾', async t => {
  t.mock.method(Date, 'now', () => closesAt - 1);
  const duplicate = Object.assign(new Error('duplicate key'), { code: '23505' });
  const fixture = transactionDatabase([
    verifiedMember,
    { rows: [{ ...publishedEvent, capacity: null }] },
    { rows: [{ registered_count: 0, mine: null }] },
    duplicate
  ]);

  await assert.rejects(
    registerForEvent(7, 101, fixture.database),
    error => error.statusCode === 409 &&
      error.message === '您已報名過此活動，請勿重複報名'
  );
  assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
});

test('US-03：活動不可報名時回傳對應狀態且不新增紀錄', async t => {
  const cases = [
    { rows: [], time: opensAt, status: 404, message: '找不到該活動' },
    { rows: [{ ...publishedEvent, is_published: false }], time: opensAt, status: 404, message: '找不到該活動' },
    { rows: [{ ...publishedEvent, registration_opens_at: null }], time: opensAt, status: 409, message: '活動尚未設定完整報名期間' },
    { rows: [publishedEvent], time: opensAt - 1, status: 409, message: '活動尚未開放報名' },
    { rows: [publishedEvent], time: closesAt, status: 409, message: '活動報名已截止' },
    { rows: [publishedEvent], time: startsAt, status: 409, message: '活動已開始，無法報名' }
  ];
  let now;
  t.mock.method(Date, 'now', () => now);
  for (const { rows, time, status, message } of cases) {
    now = time;
    const fixture = transactionDatabase([verifiedMember, { rows }]);
    await assert.rejects(registerForEvent(7, 101, fixture.database), { statusCode: status, message });
    assert.ok(!fixture.calls.some(call => /INSERT INTO registrations/.test(call.text)));
    assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
  }
});

test('US-02／US-03：未完成 Email 驗證不可報名，且不新增紀錄', async () => {
  const fixture = transactionDatabase([
    { rowCount: 1, rows: [{ email_verified_at: null }] }
  ]);

  await assert.rejects(
    registerForEvent(7, 101, fixture.database),
    error => error.statusCode === 403 && error.message.includes('Email 驗證')
  );
  assert.ok(!fixture.calls.some(call => /INSERT INTO registrations/.test(call.text)), '不得寫入報名');
  assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
});

test('US-04：活動開始前可取消本人的有效報名，即使報名已截止', async t => {
  t.mock.method(Date, 'now', () => startsAt - 1);
  const fixture = transactionDatabase([
    { rows: [{ event_id: 101 }] },
    { rows: [publishedEvent] },
    { rows: [{ status: 'registered' }] },
    { rowCount: 1, rows: [{ id: 501, user_id: 7, event_id: 101, status: 'cancelled', registered_at: new Date(opensAt) }] },
    { rowCount: 0, rows: [] } // US-11：沒有候補者可遞補
  ]);

  const result = await cancelMyRegistration(7, 501, fixture.database);

  assert.equal(result.status, 'cancelled');
  assert.equal(result.previous_status, 'registered');
  const update = fixture.calls.find(call => /UPDATE registrations\s+SET status = 'cancelled'/.test(call.text));
  assert.deepEqual(update.values, [501, 7]);
  assert.match(update.text, /user_id = \$2/);
  assert.match(update.text, /status IN \('registered', 'waitlisted'\)/);
  assert.match(fixture.calls[2].text, /SELECT starts_at FROM events WHERE id = \$1 FOR UPDATE/);
  assert.ok(fixture.calls.some(call => /promoted_at = clock_timestamp/.test(call.text)), '正式報名取消後嘗試遞補');
  assert.equal(fixture.calls.at(-2).text, 'COMMIT');
});

test('US-04：別人、已取消或不存在的報名均不可取消', async () => {
  const fixture = transactionDatabase([{ rows: [] }]);

  await assert.rejects(
    cancelMyRegistration(7, 999, fixture.database),
    error => error.statusCode === 404 &&
      error.message === '找不到可取消的本人有效報名'
  );
});

test('US-04：活動開始當下取消回傳 409 並保留原報名狀態', async t => {
  t.mock.method(Date, 'now', () => startsAt);
  const fixture = transactionDatabase([{ rows: [{ event_id: 101 }] }, { rows: [publishedEvent] }]);
  await assert.rejects(cancelMyRegistration(7, 501, fixture.database), {
    statusCode: 409,
    message: '活動已開始，無法取消報名'
  });
  assert.ok(!fixture.calls.some(call => /UPDATE registrations/.test(call.text)));
  assert.equal(fixture.calls.at(-2).text, 'ROLLBACK');
});

test('報名與取消 API handler 使用 JWT 登入者編號', async () => {
  const received = [];
  const registerHandler = createRegisterForEventHandler(
    async (userId, eventId) => {
      received.push({ action: 'register', userId, id: eventId });
      return { id: 501, user_id: userId, event_id: Number(eventId), status: 'registered' };
    }
  );
  const cancelHandler = createCancelRegistrationHandler(
    async (userId, registrationId) => {
      received.push({ action: 'cancel', userId, id: registrationId });
      return { id: Number(registrationId), user_id: userId, event_id: 101, status: 'cancelled' };
    }
  );
  const registerResponse = response();
  const cancelResponse = response();

  await registerHandler(
    { user: { id: 7 }, params: { id: '101' } },
    registerResponse
  );
  await cancelHandler(
    { user: { id: 7 }, params: { id: '501' } },
    cancelResponse
  );

  assert.equal(registerResponse.statusCode, 201);
  assert.equal(registerResponse.body.message, '報名成功');
  assert.equal(cancelResponse.statusCode, 200);
  assert.equal(cancelResponse.body.message, '取消報名成功');
  assert.deepEqual(received, [
    { action: 'register', userId: 7, id: '101' },
    { action: 'cancel', userId: 7, id: '501' }
  ]);
});
