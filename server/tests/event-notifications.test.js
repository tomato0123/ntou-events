const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { updateEvent, mockEvents } = require('../event-service');
const { mockRegistrations } = require('../registration-service');
const {
  describeEventChanges,
  buildEventUpdateNotice,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  mockNotifications
} = require('../notification-service');

// US-09：修改活動時通知已報名者。
// 本檔不連線真實資料庫：SQL 路徑使用注入的連線，HTTP 路徑使用記憶體資料。
delete process.env.USE_MOCK_DB;

const admin = { id: 30, role: 'admin' };
const owner = { id: 10, role: 'event_manager' };
const other = { id: 20, role: 'event_manager' };

const original = {
  title: '海洋講座',
  description: '說明',
  location: '電資大樓 302',
  starts_at: '2030-01-01T10:00:00Z',
  ends_at: '2030-01-01T12:00:00Z',
  registration_opens_at: '2029-12-01T00:00:00Z',
  registration_closes_at: '2029-12-31T00:00:00Z',
  is_published: true
};

// 模擬 pg 的 Pool：connect() 取得同一個 client，依序回應非交易指令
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
    release() { calls.push({ text: 'RELEASE' }); }
  };
  return { calls, database: { async connect() { return client; } } };
}

const existingRow = {
  id: 7, manager_id: owner.id, title: original.title, location: original.location,
  starts_at: new Date(original.starts_at), ends_at: new Date(original.ends_at)
};
const updatedRow = input => ({
  id: 7, manager_id: owner.id, created_at: new Date(), ...input,
  starts_at: new Date(input.starts_at), ends_at: new Date(input.ends_at)
});

test('比對異動：只有名稱、時間、地點會觸發通知，時間以台北時間顯示', () => {
  const same = describeEventChanges(original, { ...original, description: '只改說明',
    starts_at: '2030-01-01T18:00:00+08:00' });
  assert.deepEqual(same, [], '只改說明、或同一時間換時區寫法，不算異動');

  const changes = describeEventChanges(original, {
    ...original, location: '體育館', starts_at: '2030-01-02T10:00:00Z'
  });
  assert.deepEqual(changes.map(c => c.field), ['starts_at', 'location']);
  assert.equal(changes[0].from, '2030/01/01 18:00');
  assert.equal(changes[0].to, '2030/01/02 18:00');

  const notice = buildEventUpdateNotice(original, changes);
  assert.equal(notice.title, '活動異動：海洋講座');
  assert.match(notice.message, /開始時間：2030\/01\/01 18:00 → 2030\/01\/02 18:00/);
  assert.match(notice.message, /活動地點：電資大樓 302 → 體育館/);
});

test('SQL：時間或地點異動時，在同一交易內通知有效報名者並回傳人數', async () => {
  const input = { ...original, location: '體育館' };
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] },
    { rowCount: 3, rows: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }] }
  ]);

  const result = await updateEvent(7, input, owner, fixture.database);

  const texts = fixture.calls.map(call => call.text);
  assert.equal(texts[0], 'BEGIN');
  assert.match(texts[1], /FROM events WHERE id = \$1 FOR UPDATE/);
  assert.match(texts[2], /^\s*UPDATE events/);
  assert.match(texts[3], /INSERT INTO notifications[\s\S]*status = 'registered'/);
  assert.deepEqual(texts.slice(-2), ['COMMIT', 'RELEASE']);
  assert.equal(fixture.calls[3].values[0], 7);
  assert.match(fixture.calls[3].values[3], /活動地點：電資大樓 302 → 體育館/);
  assert.equal(result.notified_count, 3);
  assert.deepEqual(result.changed_fields, ['location']);
});

test('SQL：只改說明不發通知', async () => {
  const input = { ...original, description: '補充交通方式' };
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] }
  ]);
  const result = await updateEvent(7, input, owner, fixture.database);
  assert.ok(!fixture.calls.some(call => /notifications/.test(call.text)));
  assert.equal(result.notified_count, 0);
  assert.deepEqual(result.changed_fields, []);
});

test('SQL：通知寫入失敗時整筆復原，活動也不會被修改', async () => {
  const input = { ...original, location: '體育館' };
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] },
    new Error('insert failed')
  ]);
  await assert.rejects(updateEvent(7, input, owner, fixture.database), /insert failed/);
  const texts = fixture.calls.map(call => call.text);
  assert.ok(texts.includes('ROLLBACK'));
  assert.ok(!texts.includes('COMMIT'));
  assert.equal(texts.at(-1), 'RELEASE');
});

test('SQL：非負責人不能修改，也不會寫入通知', async () => {
  const fixture = transactionDatabase([{ rows: [existingRow] }]);
  await assert.rejects(updateEvent(7, { ...original, location: 'X' }, other, fixture.database),
    { statusCode: 403 });
  assert.ok(!fixture.calls.some(call => /UPDATE events|notifications/.test(call.text)));
  assert.ok(fixture.calls.some(call => call.text === 'ROLLBACK'));
});

test('SQL：我的通知只查本人，標為已讀限本人通知', async () => {
  const calls = [];
  const database = { async query(text, values) {
    calls.push({ text, values });
    if (/COUNT/.test(text)) return { rows: [{ count: 1 }] };
    if (/^\s*UPDATE/.test(text)) return { rows: [], rowCount: 0 };
    return { rows: [{ id: 1, event_id: 7, type: 'event_updated', title: 't', message: 'm',
      created_at: new Date(), read_at: null }] };
  } };
  const list = await listMyNotifications(5, database);
  assert.equal(list.unread_count, 1);
  assert.ok(calls.every(call => call.values[0] === 5));
  await assert.rejects(markNotificationRead(5, 99, database), { statusCode: 404 });
  assert.match(calls.at(-1).text, /WHERE id = \$1 AND user_id = \$2/);
  await assert.rejects(markNotificationRead(5, 'abc', database), { statusCode: 400 });
  await markAllNotificationsRead(5, database);
});

test('HTTP：管理者改時間，只有有效報名者收到通知，可標為已讀', async t => {
  process.env.USE_MOCK_DB = 'true';
  mockEvents.length = 0;
  mockRegistrations.length = 0;
  mockNotifications.length = 0;
  mockEvents.push({ ...original, id: 101, manager_id: owner.id, created_at: new Date().toISOString() });
  mockRegistrations.push(
    { id: 1, user_id: 1, event_id: 101, status: 'registered' },
    { id: 2, user_id: 2, event_id: 101, status: 'cancelled' },
    { id: 3, user_id: 3, event_id: 101, status: 'registered' }
  );

  const { generateToken } = require('../auth-middleware');
  const app = require('../index');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    mockEvents.length = 0;
    mockRegistrations.length = 0;
    mockNotifications.length = 0;
    delete process.env.USE_MOCK_DB;
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const auth = user => ({ Authorization: `Bearer ${generateToken({ email: `u${user.id}@test`, ...user })}` });
  const call = (method, path, user, body) => fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user ? auth(user) : {}) },
    body: body && JSON.stringify(body)
  });

  // 修改活動時間：route 以資料庫目前角色為準，mock 模式下需有對應的使用者
  const { mockUsers } = require('../registration-service');
  mockUsers.length = 0;
  mockUsers.push({ id: owner.id, role: 'event_manager' });
  const put = await call('PUT', '/events/101', owner, { ...original, starts_at: '2030-01-03T10:00:00Z',
    ends_at: '2030-01-03T12:00:00Z' });
  assert.equal(put.status, 200);
  const putBody = await put.json();
  assert.equal(putBody.data.notified_count, 2);
  assert.deepEqual(putBody.data.changed_fields, ['starts_at', 'ends_at']);

  const listOf = async user => (await call('GET', '/users/me/notifications', { id: user, role: 'user' })).json();
  const mine = await listOf(1);
  assert.equal(mine.unread_count, 1);
  assert.equal(mine.data[0].title, '活動異動：海洋講座');
  assert.match(mine.data[0].message, /開始時間/);
  assert.equal((await listOf(2)).data.length, 0, '已取消報名者不通知');
  assert.equal((await listOf(3)).unread_count, 1);

  // 他人的通知 404；本人標為已讀後未讀數歸零
  const id = mine.data[0].id;
  assert.equal((await call('PATCH', `/users/me/notifications/${id}/read`, { id: 3, role: 'user' })).status, 404);
  const read = await call('PATCH', `/users/me/notifications/${id}/read`, { id: 1, role: 'user' });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('cache-control'), 'no-store');
  assert.equal((await listOf(1)).unread_count, 0);

  const all = await call('PATCH', '/users/me/notifications/read-all', { id: 3, role: 'user' });
  assert.equal((await all.json()).data.updated, 1);
  assert.equal((await call('GET', '/users/me/notifications')).status, 401);

  // 只改說明：不新增通知
  const quiet = await call('PUT', '/events/101', owner, { ...original, starts_at: '2030-01-03T10:00:00Z',
    ends_at: '2030-01-03T12:00:00Z', description: '只改說明' });
  assert.equal((await quiet.json()).data.notified_count, 0);
  assert.equal(mockNotifications.length, 2);
});
