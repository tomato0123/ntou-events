const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mockEvents } = require('../event-service');
const { mockUsers, mockRegistrations, getMyRegistrations } = require('../registration-service');

test('US-12 訂閱只回傳公開活動，修改與取消公開會反映於同一訂閱網址', async t => {
  process.env.USE_MOCK_DB = 'true';
  const app = require('../index');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    mockEvents.length = 0;
    delete process.env.USE_MOCK_DB;
  });

  const event = {
    id: 101, title: '海大活動, 講座', location: '教室;202',
    description: '海洋🌊'.repeat(25) + '\\講座\r\nEND:VEVENT',
    starts_at: '2030-04-09T15:30:00+08:00', ends_at: '2030-04-09T16:30:00+08:00',
    is_published: true, manager_id: 99, registration_opens_at: '2030-03-01T08:00:00+08:00'
  };
  mockEvents.push(event,
    { ...event, id: 102, title: '尚未公開', is_published: false },
    { ...event, id: 103, title: '舊資料', is_published: undefined },
    { ...event, id: 104, title: '無效時間', ends_at: event.starts_at },
    { ...event, id: 0, title: '無效編號' },
    { ...event, id: 105, title: '日期不存在', starts_at: '2030-02-30T10:00:00Z' },
    { ...event, id: 106, title: '缺少時區', starts_at: '2030-04-09T09:00:00' },
    { ...event, id: 107, title: null });
  Object.assign(event, { email: 'account-ci@example.com', jwt: 'private-token', user_id: 898 });

  const base = 'http://127.0.0.1:' + server.address().port;
  const subscription = base + '/api/calendar.ics';
  const response = await fetch(subscription);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/calendar; charset=utf-8$/i);
  assert.equal(response.headers.get('cache-control'), 'no-cache');

  const raw = await response.text();
  for (const line of raw.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  const calendar = raw.replace(/\r\n /g, '');
  assert.ok(calendar.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(calendar.endsWith('END:VCALENDAR\r\n'));
  assert.equal((calendar.match(/^BEGIN:VEVENT$/gm) || []).length, 1);
  assert.match(calendar, /^UID:event-101@tomato0123\.ntou-events$/m);
  assert.match(calendar, /^DTSTAMP:\d{8}T\d{6}Z$/m);
  assert.match(calendar, /^DTSTART:20300409T073000Z$/m);
  assert.match(calendar, /^DTEND:20300409T083000Z$/m);
  assert.ok(calendar.includes('SUMMARY:海大活動\\, 講座\r\n'));
  assert.ok(calendar.includes('LOCATION:教室\\;202\r\n'));
  assert.ok(calendar.includes('DESCRIPTION:' + '海洋🌊'.repeat(25) + '\\\\講座\\nEND:VEVENT\r\n'));
  assert.doesNotMatch(calendar, /尚未公開|舊資料|無效時間|manager_id|registration_opens_at/);
  assert.doesNotMatch(calendar, /無效編號|日期不存在|缺少時區|account-ci|private-token|user_id/);

  event.title = '更新後的名稱';
  event.starts_at = '2030-04-09T16:00:00+08:00';
  const updated = await (await fetch(subscription)).text();
  assert.match(updated, /^UID:event-101@tomato0123\.ntou-events$/m);
  assert.match(updated, /^SUMMARY:更新後的名稱$/m);
  assert.match(updated, /^DTSTART:20300409T080000Z$/m);

  event.is_published = false;
  const empty = await fetch(subscription);
  assert.equal(empty.status, 200);
  const emptyBody = await empty.text();
  assert.doesNotMatch(emptyBody, /^BEGIN:VEVENT$/m);
  assert.match(emptyBody, /^BEGIN:VTIMEZONE$/m);
  assert.ok(emptyBody.endsWith('END:VCALENDAR\r\n'));
});

test('US-12 訂閱查詢失敗時回傳通用錯誤，健康檢查及活動 API 可獨立處理', async t => {
  const service = require('../event-service');
  const original = service.getAllEvents;
  service.getAllEvents = async search => {
    if (search !== '保留查詢') throw Object.assign(new Error('private-db-secret SQL stack'), { statusCode: 503 });
    return [];
  };
  const indexPath = require.resolve('../index');
  delete require.cache[indexPath];
  const server = require('../index').listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    service.getAllEvents = original;
    delete require.cache[indexPath];
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const result = await fetch(base + '/calendar.ics');
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { error: '取得公開行事曆失敗' });
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.deepEqual(await (await fetch(base + '/events?search=' + encodeURIComponent('保留查詢'))).json(), { data: [] });
});

test('US-12 我的報名只附上本人已公開且正式報名活動的說明', async t => {
  process.env.USE_MOCK_DB = 'true';
  const { generateToken } = require('../auth-middleware');
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = require('node:crypto').randomBytes(32).toString('hex');
  const app = require('../index');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    mockEvents.length = mockUsers.length = mockRegistrations.length = 0;
    delete process.env.USE_MOCK_DB;
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });
  const user = { id: 11, role: 'user' };
  mockUsers.push(user);
  const rows = [
    { id: 201, user_id: 11, status: 'registered', is_published: true },
    { id: 202, user_id: 11, status: 'waitlisted', is_published: true },
    { id: 203, user_id: 11, status: 'cancelled', is_published: true },
    { id: 204, user_id: 11, status: 'registered', is_published: false },
    { id: 205, user_id: 12, status: 'registered', is_published: true }
  ];
  for (const row of rows) {
    mockEvents.push({ id: row.id, is_published: row.is_published, description: '活動說明 ' + row.id });
    mockRegistrations.push({ ...row, event_id: row.id, registered_at: '2030-01-01T00:00:00Z' });
  }
  const path = 'http://127.0.0.1:' + server.address().port + '/api/users/me/registrations';
  assert.equal((await fetch(path)).status, 401);
  const response = await fetch(path, { headers: { Authorization: 'Bearer ' + generateToken(user) } });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(data.map(row => [row.event_id, row.event.is_published, row.event.description]), [
    [201, true, '活動說明 201'], [202, true, undefined], [203, true, undefined], [204, false, undefined]
  ]);

  delete process.env.USE_MOCK_DB;
  const sql = await getMyRegistrations(11, { async query(query, params) {
    assert.deepEqual(params, [11]);
    assert.match(query, /WHERE r\.user_id = \$1/);
    assert.match(query, /CASE WHEN e\.is_published AND r\.status = 'registered'/);
    return { rows: rows.slice(0, 4).map(row => ({ ...row, description: '活動說明 ' + row.id })) };
  } });
  assert.deepEqual(sql.data.map(row => row.event.description), ['活動說明 201', undefined, undefined, undefined]);
});
