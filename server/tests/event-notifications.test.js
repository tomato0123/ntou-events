const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { updateEvent, mockEvents } = require('../event-service');
const { mockRegistrations, mockUsers } = require('../registration-service');
const waitlist = require('../waitlist');
const {
  describeEventChanges,
  buildEventUpdateNotice,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deliverPendingEmails,
  setMailer,
  MAX_EMAIL_ATTEMPTS,
  mockNotifications,
  mockNotificationEmails
} = require('../notification-service');

// US-09：修改活動時以站內通知與 Email 通知報名者（AFR-01），Email 失敗可重試（NFR-07）。
// 本檔不連線真實資料庫：SQL 路徑使用注入的連線，HTTP 路徑使用記憶體資料；寄信以替身函式取代。
delete process.env.USE_MOCK_DB;

const owner = { id: 10, role: 'event_manager' };
const other = { id: 20, role: 'event_manager' };

const original = {
  title: '海洋講座',
  description: '說明',
  location: '電資大樓 302',
  category: 'lecture',
  starts_at: '2030-01-01T10:00:00Z',
  ends_at: '2030-01-01T12:00:00Z',
  registration_opens_at: '2029-12-01T00:00:00Z',
  registration_closes_at: '2029-12-31T00:00:00Z',
  is_published: true
};

// 記錄寄出的信；fail 為 true 時模擬寄信失敗
function fakeMailer({ fail = false } = {}) {
  const sent = [];
  const send = async message => {
    if (fail) throw new Error('SMTP 連線逾時');
    sent.push(message);
  };
  return { sent, send };
}

// 模擬 pg 的 Pool：connect() 取得同一個 client 依序回應交易內的指令；
// pool.query()（交易提交後寄 Email 使用）交給 onPoolQuery 處理
function transactionDatabase(responses, onPoolQuery = () => ({ rows: [], rowCount: 0 })) {
  const calls = [];
  const poolCalls = [];
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return {};
      // US-11 遞補：本檔不測遞補，一律回傳沒有人被遞補
      if (/status = 'registered', promoted_at/.test(text)) return { rows: [], rowCount: 0 };
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    release() { calls.push({ text: 'RELEASE' }); }
  };
  const database = {
    async connect() { return client; },
    async query(text, values) {
      poolCalls.push({ text, values });
      return onPoolQuery(text, values);
    }
  };
  return { calls, poolCalls, database };
}

const existingRow = {
  id: 7, manager_id: owner.id, title: original.title, location: original.location,
  starts_at: new Date(original.starts_at), ends_at: new Date(original.ends_at)
};
const updatedRow = input => ({
  id: 7, manager_id: owner.id, created_at: new Date(), capacity: null, ...input,
  starts_at: new Date(input.starts_at), ends_at: new Date(input.ends_at)
});

// 交易提交後的寄信流程：認領 → 逐封寄出 → 更新狀態
function deliveryQueries(claimedRows) {
  return text => {
    if (/WITH due AS/.test(text)) return { rows: claimedRows, rowCount: claimedRows.length };
    return { rows: [], rowCount: 1 };
  };
}

test.afterEach(() => setMailer(null));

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

  // 午夜顯示 00:00，且日期與時間之間是一般空白（不受 Node／ICU 版本影響）
  const midnight = describeEventChanges(original, { ...original, ends_at: '2030-01-01T16:00:00Z' });
  assert.equal(midnight[0].to, '2030/01/02 00:00');

  const notice = buildEventUpdateNotice(original, changes);
  assert.equal(notice.title, '活動異動：海洋講座');
  assert.match(notice.message, /開始時間：2030\/01\/01 18:00 → 2030\/01\/02 18:00/);
  assert.match(notice.message, /活動地點：電資大樓 302 → 體育館/);
});

test('SQL：異動時在同一交易內寫入站內通知與待寄 Email，提交後才寄信', async () => {
  const mail = fakeMailer();
  setMailer(mail.send);
  const input = { ...original, location: '體育館' };
  const claimed = [1, 2, 3].map(n => ({
    id: n, notification_id: n, attempts: 1, email: `u${n}@example.com`, name: `U${n}`,
    title: '活動異動：海洋講座', message: '你報名的活動「海洋講座」資訊已更新。\n活動地點：電資大樓 302 → 體育館'
  }));
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] },
    { rowCount: 3, rows: [{ notification_id: 1 }, { notification_id: 2 }, { notification_id: 3 }] }
  ], deliveryQueries(claimed));

  const result = await updateEvent(7, input, owner, fixture.database);

  const texts = fixture.calls.map(call => call.text);
  assert.equal(texts[0], 'BEGIN');
  assert.match(texts[1], /FROM events WHERE id = \$1 FOR UPDATE/);
  assert.match(texts[2], /^\s*UPDATE events/);
  assert.match(texts[3], /INSERT INTO notifications[\s\S]*status IN \('registered', 'waitlisted'\)[\s\S]*INSERT INTO notification_emails/);
  assert.match(texts[4], /promoted_at/, '通知寫在遞補之前，對象是修改當下的名單');
  assert.deepEqual(texts.slice(-2), ['COMMIT', 'RELEASE']);
  assert.equal(fixture.calls[3].values[0], 7);
  assert.match(fixture.calls[3].values[3], /活動地點：電資大樓 302 → 體育館/);

  // 寄信在交易外：先認領該活動的待寄信件，再逐封標為已寄出
  assert.match(fixture.poolCalls[0].text, /FOR UPDATE OF e SKIP LOCKED/);
  assert.equal(fixture.poolCalls[0].values[1], 7);
  assert.equal(fixture.poolCalls.filter(call => /status = 'sent'/.test(call.text)).length, 3);
  assert.deepEqual(mail.sent.map(m => m.to), ['u1@example.com', 'u2@example.com', 'u3@example.com']);
  assert.match(mail.sent[0].subject, /活動異動：海洋講座/);
  assert.match(mail.sent[0].text, /活動地點：電資大樓 302 → 體育館/);

  assert.equal(result.notified_count, 3);
  assert.deepEqual(result.changed_fields, ['location']);
  assert.deepEqual(result.email, { attempted: 3, sent: 3, retrying: 0, failed: 0 });
});

test('SQL：只改說明不發站內通知也不寄信', async () => {
  const mail = fakeMailer();
  setMailer(mail.send);
  const input = { ...original, description: '補充交通方式' };
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] }
  ]);
  const result = await updateEvent(7, input, owner, fixture.database);
  assert.ok(!fixture.calls.some(call => /notifications/.test(call.text)));
  assert.equal(fixture.poolCalls.length, 0);
  assert.equal(mail.sent.length, 0);
  assert.equal(result.notified_count, 0);
  assert.equal(result.email, null);
});

test('SQL：通知寫入失敗時整筆復原，活動不會被修改，也不寄信', async () => {
  const mail = fakeMailer();
  setMailer(mail.send);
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
  assert.equal(mail.sent.length, 0);
});

test('SQL：非負責人不能修改，也不會寫入通知', async () => {
  const fixture = transactionDatabase([{ rows: [existingRow] }]);
  await assert.rejects(updateEvent(7, { ...original, location: 'X' }, other, fixture.database),
    { statusCode: 403 });
  assert.ok(!fixture.calls.some(call => /UPDATE events|notifications/.test(call.text)));
  assert.ok(fixture.calls.some(call => call.text === 'ROLLBACK'));
});

test('NFR-07：寄信失敗不影響已提交的活動修改，排入退避重試；達上限標為 failed', async () => {
  setMailer(fakeMailer({ fail: true }).send);
  const input = { ...original, location: '體育館' };
  const claimed = [
    { id: 1, notification_id: 1, attempts: 1, email: 'a@example.com', name: 'A', title: 't', message: 'm' },
    { id: 2, notification_id: 2, attempts: MAX_EMAIL_ATTEMPTS, email: 'b@example.com', name: 'B', title: 't', message: 'm' }
  ];
  const fixture = transactionDatabase([
    { rows: [existingRow] },
    { rows: [updatedRow(input)] },
    { rowCount: 2, rows: [{ notification_id: 1 }, { notification_id: 2 }] }
  ], deliveryQueries(claimed));

  const result = await updateEvent(7, input, owner, fixture.database);

  assert.ok(fixture.calls.some(call => call.text === 'COMMIT'), '活動修改照常提交');
  assert.equal(result.location, '體育館');
  assert.deepEqual(result.email, { attempted: 2, sent: 0, retrying: 1, failed: 1 });
  const failures = fixture.poolCalls.filter(call => /SET status = \$2, last_error = \$3/.test(call.text));
  assert.deepEqual(failures.map(call => call.values.slice(0, 4)), [
    [1, 'pending', 'SMTP 連線逾時', 1],
    [2, 'failed', 'SMTP 連線逾時', 0]
  ]);
});

test('NFR-07：資料庫暫時無法使用時，寄信流程不丟出錯誤', async () => {
  const database = { async query() { throw new Error('connection terminated'); } };
  const summary = await deliverPendingEmails(database);
  assert.equal(summary.sent, 0);
  assert.match(summary.error, /稍後重試/);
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

test('HTTP：改時間後正式與候補報名者收到站內通知與 Email，失敗可查看並手動重試', async t => {
  process.env.USE_MOCK_DB = 'true';
  const reset = () => {
    mockEvents.length = 0;
    mockRegistrations.length = 0;
    mockUsers.length = 0;
    mockNotifications.length = 0;
    mockNotificationEmails.length = 0;
  };
  reset();
  mockEvents.push({ ...original, id: 101, manager_id: owner.id, capacity: null,
    created_at: new Date().toISOString() });
  mockUsers.push(
    { id: owner.id, role: 'event_manager', name: '負責人', email: 'owner@example.com' },
    { id: other.id, role: 'event_manager', name: '其他管理者', email: 'other@example.com' },
    { id: 1, role: 'user', name: '小明', email: 'u1@example.com' },
    { id: 2, role: 'user', name: '小華', email: 'u2@example.com' },
    { id: 3, role: 'user', name: '小美', email: 'u3@example.com' }
  );
  mockRegistrations.push(
    { id: 1, user_id: 1, event_id: 101, status: 'registered', registered_at: '2029-12-02T00:00:00Z' },
    { id: 2, user_id: 2, event_id: 101, status: 'cancelled', registered_at: '2029-12-02T00:00:00Z' },
    { id: 3, user_id: 3, event_id: 101, status: 'waitlisted', registered_at: '2029-12-03T00:00:00Z' }
  );
  // 本測試只看異動通知；不限名額時候補者會被遞補，遞補信另以替身吸收
  waitlist.setMailer(async () => {});

  const { generateToken } = require('../auth-middleware');
  const app = require('../index');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    reset();
    waitlist.setMailer(null);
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

  // 第一次修改：寄信失敗，修改仍成功，信件排入重試
  setMailer(fakeMailer({ fail: true }).send);
  const changed = { ...original, starts_at: '2030-01-03T10:00:00Z', ends_at: '2030-01-03T12:00:00Z' };
  const put = await call('PUT', '/events/101', owner, changed);
  assert.equal(put.status, 200);
  const putBody = (await put.json()).data;
  assert.equal(putBody.notified_count, 2, '正式與候補報名者各一則，已取消者不通知');
  assert.deepEqual(putBody.changed_fields, ['starts_at', 'ends_at']);
  assert.deepEqual(putBody.email, { attempted: 2, sent: 0, retrying: 2, failed: 0 });
  assert.equal(Date.parse(mockEvents[0].starts_at), Date.parse(changed.starts_at), '活動修改照常保存');

  const listOf = async user => (await call('GET', '/users/me/notifications', { id: user, role: 'user' })).json();
  const mine = await listOf(1);
  assert.equal(mine.unread_count, 1);
  assert.equal(mine.data[0].title, '活動異動：海洋講座');
  assert.match(mine.data[0].message, /開始時間/);
  assert.equal((await listOf(2)).data.length, 0, '已取消報名者不通知');
  assert.equal((await listOf(3)).unread_count, 1, '候補者也收到通知');

  // 持續失敗直到上限：模擬重試排程在退避時間到期後執行
  for (let attempt = 2; attempt <= MAX_EMAIL_ATTEMPTS; attempt += 1) {
    mockNotificationEmails.forEach(email => { email.next_attempt_at = new Date(0).toISOString(); });
    await deliverPendingEmails();
  }
  assert.ok(mockNotificationEmails.every(email => email.status === 'failed'));

  // 負責人可看到錯誤狀態（不含收件 Email），其他管理者不可
  const statusUrl = '/manage/events/101/notification-emails';
  assert.equal((await call('GET', statusUrl, other)).status, 403);
  const statusRes = await call('GET', statusUrl, owner);
  assert.equal(statusRes.headers.get('cache-control'), 'no-store');
  const status = (await statusRes.json()).data;
  assert.equal(status.failed, 2);
  assert.equal(status.failures[0].last_error, 'SMTP 連線逾時');
  assert.equal(status.failures[0].attempts, MAX_EMAIL_ATTEMPTS);
  assert.ok(!JSON.stringify(status).includes('@example.com'), '狀態不洩漏報名者 Email');

  // 手動重試成功
  const mail = fakeMailer();
  setMailer(mail.send);
  assert.equal((await call('POST', `${statusUrl}/retry`, other)).status, 403);
  const retry = await call('POST', `${statusUrl}/retry`, owner);
  assert.equal(retry.status, 200);
  const retryBody = (await retry.json()).data;
  assert.equal(retryBody.requeued, 2);
  assert.deepEqual({ sent: retryBody.status.sent, failed: retryBody.status.failed }, { sent: 2, failed: 0 });
  assert.deepEqual(mail.sent.map(m => m.to).sort(), ['u1@example.com', 'u3@example.com']);
  assert.match(mail.sent[0].text, /開始時間/);
  assert.match(mail.sent[0].text, /notifications\.html/);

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

  // 只改說明：不新增通知、不寄信
  const quiet = await call('PUT', '/events/101', owner, { ...changed, description: '只改說明' });
  const quietBody = (await quiet.json()).data;
  assert.equal(quietBody.notified_count, 0);
  assert.equal(quietBody.email, null);
  assert.equal(mockNotifications.length, 2);
  assert.equal(mail.sent.length, 2);
});
