const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { updateEvent, mockEvents } = require('../event-service');
const { mockRegistrations, mockUsers } = require('../registration-service');
const waitlist = require('../waitlist');
const { createMailer } = require('../mail-adapter');
const {
  describeEventChanges,
  planEventNotice,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deliverPendingEmails,
  setMailer,
  MAX_EMAIL_ATTEMPTS,
  mockNotifications,
  mockNotificationEmails
} = require('../notification-service');

// US-09：已公開活動的核心資訊異動或下架時，以站內通知與 Email 通知正式與候補報名者（AFR-01），
// Email 失敗可重試（NFR-07）。測試名稱前的 [n] 對應小組驗收清單編號。
// 本檔不連線真實資料庫：SQL 路徑使用注入的連線，HTTP 路徑使用記憶體資料；寄信以替身取代。
delete process.env.USE_MOCK_DB;

const owner = { id: 10, role: 'event_manager' };
const other = { id: 20, role: 'event_manager' };

const original = {
  title: '海洋講座',
  description: '說明',
  organizer: '測試社團', location: '電資大樓 302',
  category: 'lecture',
  starts_at: '2030-01-01T10:00:00Z',
  ends_at: '2030-01-01T12:00:00Z',
  registration_opens_at: '2029-12-01T00:00:00Z',
  registration_closes_at: '2029-12-31T00:00:00Z',
  is_published: true,
  capacity: null
};

// 記錄寄出的信；fail 為 true 時模擬寄信失敗。回傳 'smtp' 表示已實際寄出
function fakeMailer({ fail = false } = {}) {
  const sent = [];
  const send = async message => {
    if (fail) throw new Error('SMTP 連線逾時');
    sent.push(message);
    return 'smtp';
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
      // US-11 遞補：本段不測遞補，一律回傳沒有人被遞補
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

const existingRow = (overrides = {}) => ({
  id: 7, manager_id: owner.id, title: original.title, location: original.location,
  starts_at: new Date(original.starts_at), ends_at: new Date(original.ends_at), is_published: true,
  ...overrides
});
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
const claimedRow = (id, attempts = 1) => ({
  id, notification_id: id, attempts, email: `u${id}@example.test`, name: `U${id}`,
  title: '活動異動：海洋講座', message: '你報名的活動「海洋講座」資訊已更新。'
});
const statusUpdates = poolCalls => poolCalls
  .filter(call => /^\s*UPDATE notification_emails\s+SET status = \$2/.test(call.text))
  .map(call => call.values);

const quietErrors = () => {
  const error = console.error;
  console.error = () => {};
  return () => { console.error = error; };
};

test.afterEach(() => setMailer(null));

// ==========================================
// 通知規則（AFR-01，小組決策）
// ==========================================

test('[1][2][3][9] 已公開活動修改名稱、開始／結束時間、地點各自通知；同時改多欄只產生一則整合通知', () => {
  const cases = [
    [{ title: '海洋講座（更新）' }, ['title']],
    [{ starts_at: '2030-01-01T11:00:00Z' }, ['starts_at']],
    [{ ends_at: '2030-01-01T13:00:00Z' }, ['ends_at']],
    [{ location: '體育館' }, ['location']],
    [{ title: '新名稱', starts_at: '2030-01-02T10:00:00Z', ends_at: '2030-01-02T12:00:00Z', location: '體育館' },
      ['title', 'starts_at', 'ends_at', 'location']]
  ];
  for (const [change, fields] of cases) {
    const plan = planEventNotice(original, { ...original, ...change });
    assert.deepEqual(plan.changes.map(c => c.field), fields);
    assert.equal(plan.notice.type, 'event_updated', JSON.stringify(change));
    assert.equal(plan.notice.title, '活動異動：海洋講座', '以修改前名稱稱呼活動');
    assert.equal(plan.notice.message.split('\n').length, 1 + fields.length, '每個異動欄位一行，整合為一則');
  }
  const all = planEventNotice(original, { ...original, ...cases[4][0] });
  assert.match(all.notice.message, /活動名稱：海洋講座 → 新名稱/);
  assert.match(all.notice.message, /開始時間：2030\/01\/01 18:00 → 2030\/01\/02 18:00/);
  assert.match(all.notice.message, /活動地點：電資大樓 302 → 體育館/);
});

test('[4][20] 已公開活動下架發送下架通知；同時修改核心資訊只發一則下架通知，不稱為取消', () => {
  const only = planEventNotice(original, { ...original, is_published: false });
  assert.equal(only.notice.type, 'event_unpublished');
  assert.equal(only.notice.title, '活動下架：海洋講座');
  assert.match(only.notice.message, /已由主辦者下架/);
  assert.match(only.notice.message, /下架不代表活動取消，你的報名或候補紀錄維持不變/);
  assert.doesNotMatch(only.notice.message, /同時更新的資訊/);

  const both = planEventNotice(original, { ...original, is_published: false, location: '體育館',
    starts_at: '2030-01-03T10:00:00Z' });
  assert.equal(both.notice.type, 'event_unpublished', '下架為主，不另發異動通知');
  assert.match(both.notice.message, /同時更新的資訊：\n開始時間：.*\n活動地點：電資大樓 302 → 體育館/);
});

test('[5][6] 未發布活動的編輯不通知；首次發布與重新發布不觸發異動通知', () => {
  const draft = { ...original, is_published: false };
  assert.equal(planEventNotice(draft, { ...draft, location: '體育館', title: '改名' }).notice, null, '未公開 → 未公開');
  assert.equal(planEventNotice(draft, { ...draft, is_published: true }).notice, null, '首次發布');
  assert.equal(planEventNotice(draft, { ...draft, is_published: true, location: '體育館' }).notice, null,
    '發布時一併修改也不屬於異動');
});

test('[7][8] 非核心欄位修改與未實際變更不通知；同一時間點換時區寫法不算異動', () => {
  const nonCore = [
    { description: '補充交通方式' },
    { category: 'sports' },
    { registration_opens_at: '2029-11-01T00:00:00Z', registration_closes_at: '2029-12-30T00:00:00Z' },
    { capacity: 50 }
  ];
  for (const change of nonCore) {
    assert.equal(planEventNotice(original, { ...original, ...change }).notice, null, JSON.stringify(change));
  }
  assert.equal(planEventNotice(original, { ...original }).notice, null, '完全未變更');
  assert.equal(planEventNotice(original, { ...original, starts_at: '2030-01-01T18:00:00+08:00',
    ends_at: new Date(original.ends_at) }).notice, null, '時區寫法或型別不同但時間點相同');
  assert.equal(planEventNotice(original, { ...original, title: '海洋講座' }).notice, null, '值相同');
});

test('通知內容以台北時間 YYYY/MM/DD HH:mm 顯示，午夜為 00:00', () => {
  const [change] = describeEventChanges(original, { ...original, ends_at: '2030-01-01T16:00:00Z' });
  assert.equal(change.from, '2030/01/01 20:00');
  assert.equal(change.to, '2030/01/02 00:00');
});

// ==========================================
// 交易與寄送（SQL 路徑）
// ==========================================

test('[3][10][11] SQL：異動時在同一交易內寫入站內通知與待寄 Email（正式＋候補、排除取消），提交後才寄信', async () => {
  const mail = fakeMailer();
  setMailer(mail.send);
  const input = { ...original, location: '體育館' };
  const fixture = transactionDatabase([
    { rows: [existingRow()] },
    { rows: [updatedRow(input)] },
    { rowCount: 3, rows: [{ notification_id: 1 }, { notification_id: 2 }, { notification_id: 3 }] }
  ], deliveryQueries([claimedRow(1), claimedRow(2), claimedRow(3)]));

  const result = await updateEvent(7, input, owner, fixture.database);

  const texts = fixture.calls.map(call => call.text);
  assert.equal(texts[0], 'BEGIN');
  assert.match(texts[1], /is_published\s+FROM events WHERE id = \$1 FOR UPDATE/);
  assert.match(texts[2], /^\s*UPDATE events/);
  assert.match(texts[3], /INSERT INTO notifications[\s\S]*SELECT DISTINCT r\.user_id[\s\S]*status IN \('registered', 'waitlisted'\)[\s\S]*INSERT INTO notification_emails/);
  assert.match(texts[4], /promoted_at/, '通知寫在遞補之前，對象是修改當下的名單');
  assert.deepEqual(texts.slice(-2), ['COMMIT', 'RELEASE']);
  assert.equal(fixture.calls[3].values[1], 'event_updated');
  assert.match(fixture.calls[3].values[3], /活動地點：電資大樓 302 → 體育館/);

  // 寄信在交易外：先以 SKIP LOCKED 認領該活動的待寄信件，再逐封標為 sent
  assert.match(fixture.poolCalls[0].text, /FOR UPDATE OF e SKIP LOCKED/);
  assert.equal(fixture.poolCalls[0].values[1], 7);
  assert.deepEqual(statusUpdates(fixture.poolCalls).map(values => values[1]), ['sent', 'sent', 'sent']);
  assert.deepEqual(mail.sent.map(m => m.to), ['u1@example.test', 'u2@example.test', 'u3@example.test']);

  assert.equal(result.notification_type, 'event_updated');
  assert.equal(result.notified_count, 3);
  assert.deepEqual(result.changed_fields, ['location']);
  assert.deepEqual(result.email, { attempted: 3, sent: 3, logged: 0, retrying: 0, failed: 0 });
});

test('[4] SQL：下架時寫入 event_unpublished 通知，不修改任何報名狀態', async () => {
  setMailer(fakeMailer().send);
  const input = { ...original, is_published: false };
  const fixture = transactionDatabase([
    { rows: [existingRow()] },
    { rows: [updatedRow(input)] },
    { rowCount: 1, rows: [{ notification_id: 1 }] }
  ], deliveryQueries([claimedRow(1)]));
  const result = await updateEvent(7, input, owner, fixture.database);
  const insert = fixture.calls.find(call => /INSERT INTO notifications/.test(call.text));
  assert.equal(insert.values[1], 'event_unpublished');
  assert.match(insert.values[3], /下架不代表活動取消/);
  assert.ok(!fixture.calls.some(call => /status = 'cancelled'|SET status = 'waitlisted'/.test(call.text)),
    '不取消或降級既有報名');
  assert.equal(result.notification_type, 'event_unpublished');
  assert.deepEqual(result.changed_fields, []);
});

test('[5][7] SQL：未發布活動的編輯、已發布活動只改說明，都不寫通知也不寄信', async () => {
  for (const [before, input] of [
    [existingRow({ is_published: false }), { ...original, is_published: false, location: '體育館' }],
    [existingRow(), { ...original, description: '補充交通方式' }]
  ]) {
    const mail = fakeMailer();
    setMailer(mail.send);
    const fixture = transactionDatabase([{ rows: [before] }, { rows: [updatedRow(input)] }]);
    const result = await updateEvent(7, input, owner, fixture.database);
    assert.ok(!fixture.calls.some(call => /notifications/.test(call.text)));
    assert.equal(fixture.poolCalls.length, 0);
    assert.equal(mail.sent.length, 0);
    assert.equal(result.notification_type, null);
    assert.equal(result.notified_count, 0);
    assert.equal(result.email, null);
  }
});

test('[16] SQL：通知寫入失敗時整筆復原，活動不會被修改，也不寄信', async () => {
  const mail = fakeMailer();
  setMailer(mail.send);
  const input = { ...original, location: '體育館' };
  const fixture = transactionDatabase([
    { rows: [existingRow()] },
    { rows: [updatedRow(input)] },
    new Error('insert failed')
  ]);
  await assert.rejects(updateEvent(7, input, owner, fixture.database), /insert failed/);
  const texts = fixture.calls.map(call => call.text);
  assert.ok(texts.includes('ROLLBACK'));
  assert.ok(!texts.includes('COMMIT'));
  assert.equal(texts.at(-1), 'RELEASE');
  assert.equal(fixture.poolCalls.length, 0);
  assert.equal(mail.sent.length, 0);
});

test('[17] SQL：非負責人不能修改，也不會寫入通知', async () => {
  const fixture = transactionDatabase([{ rows: [existingRow()] }]);
  await assert.rejects(updateEvent(7, { ...original, location: 'X' }, other, fixture.database),
    { statusCode: 403 });
  assert.ok(!fixture.calls.some(call => /UPDATE events|notifications/.test(call.text)));
  assert.ok(fixture.calls.some(call => call.text === 'ROLLBACK'));
});

test('[12][13] SMTP：經共用寄信服務實際寄出標為 sent；SMTP 失敗不回滾已提交的修改，錯誤不含密碼', async () => {
  const smtpEnv = { MAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587',
    SMTP_USER: 'mailer@example.test', SMTP_PASS: 'fake-secret-pass', MAIL_FROM: 'noreply@example.test' };
  const delivered = [];
  setMailer(createMailer(smtpEnv, { createTransport: () => ({
    async sendMail(message) { delivered.push(message); }
  }) }));
  const ok = transactionDatabase([], deliveryQueries([claimedRow(1)]));
  assert.deepEqual(await deliverPendingEmails(ok.database), { attempted: 1, sent: 1, logged: 0, retrying: 0, failed: 0 });
  assert.equal(delivered[0].from, 'noreply@example.test');
  assert.equal(statusUpdates(ok.poolCalls)[0][1], 'sent');

  setMailer(createMailer(smtpEnv, { createTransport: () => ({
    async sendMail() { throw Object.assign(new Error('535 bad credentials fake-secret-pass'), { responseCode: 535 }); }
  }) }));
  const input = { ...original, location: '體育館' };
  const fixture = transactionDatabase([
    { rows: [existingRow()] },
    { rows: [updatedRow(input)] },
    { rowCount: 1, rows: [{ notification_id: 1 }] }
  ], deliveryQueries([claimedRow(1)]));
  const restore = quietErrors();
  let result;
  try {
    result = await updateEvent(7, input, owner, fixture.database);
  } finally {
    restore();
  }
  assert.ok(fixture.calls.some(call => call.text === 'COMMIT'), '活動修改照常提交');
  assert.equal(result.location, '體育館');
  assert.deepEqual(result.email, { attempted: 1, sent: 0, logged: 0, retrying: 1, failed: 0 });
  const failure = fixture.poolCalls.find(call => /SET status = \$2, last_error = \$3/.test(call.text));
  assert.equal(failure.values[1], 'pending');
  assert.match(failure.values[2], /^SMTP 寄送失敗（535）/);
  assert.ok(!failure.values[2].includes('fake-secret-pass'), '錯誤原因不含 SMTP 密碼');
});

test('[14] 自動重試：第 1～4 次失敗後依 1、5、15、60 分鐘重試，第 5 次失敗標為 failed', async () => {
  setMailer(fakeMailer({ fail: true }).send);
  const restore = quietErrors();
  const updates = [];
  try {
    for (let attempt = 1; attempt <= MAX_EMAIL_ATTEMPTS; attempt += 1) {
      const fixture = transactionDatabase([], deliveryQueries([claimedRow(1, attempt)]));
      await deliverPendingEmails(fixture.database);
      updates.push(fixture.poolCalls.find(call => /SET status = \$2, last_error = \$3/.test(call.text)).values);
    }
  } finally {
    restore();
  }
  assert.equal(MAX_EMAIL_ATTEMPTS, 5);
  assert.deepEqual(updates.map(values => [values[1], values[3]]), [
    ['pending', 1], ['pending', 5], ['pending', 15], ['pending', 60], ['failed', 0]
  ]);
  assert.ok(updates.every(values => values[2] === 'SMTP 連線逾時'), '保存錯誤原因');
});

test('開發模式：MAIL_TRANSPORT=console 的信件標為 logged，不計入已寄出', async () => {
  const log = console.log;
  console.log = () => {};
  setMailer(createMailer({ MAIL_TRANSPORT: 'console' }));
  try {
    const fixture = transactionDatabase([], deliveryQueries([claimedRow(1)]));
    const summary = await deliverPendingEmails(fixture.database);
    assert.deepEqual(summary, { attempted: 1, sent: 0, logged: 1, retrying: 0, failed: 0 });
    assert.equal(statusUpdates(fixture.poolCalls)[0][1], 'logged');
  } finally {
    console.log = log;
  }
});

test('NFR-07：資料庫暫時無法使用時，寄信流程不丟出錯誤', async () => {
  const database = { async query() { throw new Error('connection terminated'); } };
  const restore = quietErrors();
  try {
    const summary = await deliverPendingEmails(database);
    assert.equal(summary.sent, 0);
    assert.match(summary.error, /稍後重試/);
  } finally {
    restore();
  }
});

test('[17] SQL：我的通知只查本人，標為已讀限本人通知', async () => {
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

// ==========================================
// HTTP（記憶體資料，與資料庫模式行為一致）
// ==========================================

test.describe('HTTP：活動修改、通知與寄送狀態', () => {
  let base;
  let server;
  const { generateToken } = require('../auth-middleware');

  const reset = () => {
    mockEvents.length = 0;
    mockRegistrations.length = 0;
    mockUsers.length = 0;
    mockNotifications.length = 0;
    mockNotificationEmails.length = 0;
  };
  const auth = user => ({ Authorization: `Bearer ${generateToken({ email: `u${user.id}@test`, ...user })}` });
  const call = (method, path, user, body) => fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user ? auth(user) : {}) },
    body: body && JSON.stringify(body)
  });
  const put = async (body, user = owner) => {
    const response = await call('PUT', '/events/101', user, body);
    return { status: response.status, data: (await response.json()).data };
  };
  const listOf = async id => (await call('GET', '/users/me/notifications', { id, role: 'user' })).json();
  const seed = (event = {}) => {
    reset();
    mockEvents.push({ ...original, id: 101, manager_id: owner.id, created_at: new Date().toISOString(), ...event });
    mockUsers.push(
      { id: owner.id, role: 'event_manager', name: '負責人', email: 'owner@example.test' },
      { id: other.id, role: 'event_manager', name: '其他管理者', email: 'other@example.test' },
      { id: 1, role: 'user', name: '小明', email: 'u1@example.test' },
      { id: 2, role: 'user', name: '小華', email: 'u2@example.test' },
      { id: 3, role: 'user', name: '小美', email: 'u3@example.test' },
      { id: 4, role: 'user', name: '未報名', email: 'u4@example.test' }
    );
    mockRegistrations.push(
      { id: 1, user_id: 1, event_id: 101, status: 'registered', registered_at: '2029-12-02T00:00:00Z' },
      { id: 2, user_id: 2, event_id: 101, status: 'cancelled', registered_at: '2029-12-02T00:00:00Z' },
      { id: 3, user_id: 3, event_id: 101, status: 'waitlisted', registered_at: '2029-12-03T00:00:00Z' }
    );
  };

  test.before(async () => {
    process.env.USE_MOCK_DB = 'true';
    const app = require('../index');
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  test.after(async () => {
    await new Promise(resolve => server.close(resolve));
    reset();
    waitlist.setMailer(null);
    delete process.env.USE_MOCK_DB;
  });
  test.beforeEach(() => waitlist.setMailer(async () => 'smtp'));

  test('[9][10][11][13][15][17] 多欄異動只發一則；正式與候補收到、取消與未報名不收；失敗可查看並手動重試', async () => {
    seed({ capacity: 1 });
    setMailer(fakeMailer({ fail: true }).send);
    const restore = quietErrors();
    let first;
    try {
      first = await put({ ...original, capacity: 1, starts_at: '2030-01-03T10:00:00Z', ends_at: '2030-01-03T12:00:00Z',
        location: '體育館' });
      for (let attempt = 2; attempt <= MAX_EMAIL_ATTEMPTS; attempt += 1) {
        mockNotificationEmails.forEach(email => { email.next_attempt_at = new Date(0).toISOString(); });
        await deliverPendingEmails();
      }
    } finally {
      restore();
    }
    assert.equal(first.status, 200);
    assert.equal(first.data.notification_type, 'event_updated');
    assert.equal(first.data.notified_count, 2, '正式與候補各一則');
    assert.deepEqual(first.data.changed_fields, ['starts_at', 'ends_at', 'location']);
    assert.deepEqual(first.data.email, { attempted: 2, sent: 0, logged: 0, retrying: 2, failed: 0 });
    assert.equal(Date.parse(mockEvents[0].starts_at), Date.parse('2030-01-03T10:00:00Z'), 'Email 失敗不影響修改');
    assert.equal(mockNotifications.length, 2, '每位收件者只有一則整合通知');
    assert.equal(mockNotificationEmails.length, 2, '每位收件者只有一封 Email');

    const mine = await listOf(1);
    assert.equal(mine.unread_count, 1);
    assert.match(mine.data[0].message, /開始時間[\s\S]*結束時間[\s\S]*活動地點/);
    assert.equal((await listOf(3)).unread_count, 1, '候補者收到');
    assert.equal((await listOf(2)).data.length, 0, '已取消者不收到');
    assert.equal((await listOf(4)).data.length, 0, '未報名者不收到');
    assert.ok(mockNotificationEmails.every(email => email.status === 'failed' && email.attempts === MAX_EMAIL_ATTEMPTS));

    // 寄送狀態：負責人可看（不含收件 Email），其他管理者、一般使用者、未登入不可
    const statusUrl = '/manage/events/101/notification-emails';
    assert.equal((await call('GET', statusUrl, other)).status, 403);
    assert.equal((await call('GET', statusUrl, { id: 1, role: 'user' })).status, 403);
    assert.equal((await call('GET', statusUrl)).status, 401);
    assert.equal((await call('GET', '/manage/events/999/notification-emails', owner)).status, 404);
    const statusRes = await call('GET', statusUrl, owner);
    assert.equal(statusRes.headers.get('cache-control'), 'no-store');
    const status = (await statusRes.json()).data;
    assert.deepEqual({ pending: status.pending, sent: status.sent, logged: status.logged, failed: status.failed },
      { pending: 0, sent: 0, logged: 0, failed: 2 });
    assert.equal(status.failures[0].last_error, 'SMTP 連線逾時');
    assert.ok(!JSON.stringify(status).includes('@example.test'), '狀態不洩漏報名者 Email');

    // [15] 手動重新寄送：其他管理者不可；負責人重試後寄出
    const mail = fakeMailer();
    setMailer(mail.send);
    assert.equal((await call('POST', `${statusUrl}/retry`, other)).status, 403);
    const retry = await call('POST', `${statusUrl}/retry`, owner);
    assert.equal(retry.status, 200);
    const retryBody = (await retry.json()).data;
    assert.equal(retryBody.requeued, 2);
    assert.deepEqual({ sent: retryBody.status.sent, failed: retryBody.status.failed }, { sent: 2, failed: 0 });
    assert.deepEqual(mail.sent.map(m => m.to).sort(), ['u1@example.test', 'u3@example.test']);
    assert.match(mail.sent[0].text, /notifications\.html/);

    // [17] 他人的通知 404；本人可標為已讀；未登入 401
    const id = mine.data[0].id;
    assert.equal((await call('PATCH', `/users/me/notifications/${id}/read`, { id: 3, role: 'user' })).status, 404);
    const read = await call('PATCH', `/users/me/notifications/${id}/read`, { id: 1, role: 'user' });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('cache-control'), 'no-store');
    assert.equal((await listOf(1)).unread_count, 0);
    assert.equal((await (await call('PATCH', '/users/me/notifications/read-all', { id: 3, role: 'user' })).json())
      .data.updated, 1);
    assert.equal((await call('GET', '/users/me/notifications')).status, 401);
  });

  test('[4][20] 下架並同時改地點：每人只收到一則下架通知與一封信，報名狀態不變', async () => {
    // 名額已滿（1 人），避免 US-11 因名額不限而遞補候補者，干擾「下架不改報名狀態」的判斷
    seed({ capacity: 1 });
    const mail = fakeMailer();
    setMailer(mail.send);
    const result = await put({ ...original, capacity: 1, is_published: false, location: '體育館' });
    assert.equal(result.status, 200);
    assert.equal(result.data.notification_type, 'event_unpublished');
    assert.equal(result.data.notified_count, 2);
    assert.deepEqual(mockNotifications.map(n => n.type), ['event_unpublished', 'event_unpublished']);
    assert.equal(mail.sent.length, 2);
    assert.match(mail.sent[0].subject, /活動下架：海洋講座/);
    assert.match(mail.sent[0].text, /下架不代表活動取消/);
    assert.deepEqual(mockRegistrations.map(r => r.status), ['registered', 'cancelled', 'waitlisted'], '不變更報名狀態');
  });

  test('[5][6][1] 未發布編輯不通知、首次發布不通知、發布後改名稱通知、下架通知、重新發布不通知', async () => {
    seed({ is_published: false });
    const mail = fakeMailer();
    setMailer(mail.send);
    const steps = [
      [{ ...original, is_published: false, location: '體育館' }, null],
      [{ ...original, is_published: true, location: '體育館' }, null],
      [{ ...original, is_published: true, location: '體育館', title: '海洋講座（更新）' }, 'event_updated'],
      [{ ...original, is_published: false, location: '體育館', title: '海洋講座（更新）' }, 'event_unpublished'],
      [{ ...original, is_published: true, location: '體育館', title: '海洋講座（更新）' }, null]
    ];
    for (const [body, type] of steps) {
      const result = await put(body);
      assert.equal(result.status, 200);
      assert.equal(result.data.notification_type, type, JSON.stringify({ published: body.is_published, title: body.title }));
      assert.equal(result.data.notified_count, type ? 2 : 0);
    }
    assert.equal(mockNotifications.length, 4, '只有兩次各通知 2 人');
    assert.equal(mail.sent.length, 4);
  });

  test('[7][8] 已公開活動只改說明、分類、報名期間、名額或送出相同內容都不通知', async () => {
    seed();
    setMailer(fakeMailer().send);
    for (const body of [
      { ...original },
      { ...original, description: '補充交通方式' },
      { ...original, category: 'sports' },
      { ...original, registration_opens_at: '2029-11-01T00:00:00Z' },
      { ...original, capacity: 20 },
      { ...original, starts_at: '2030-01-01T18:00:00+08:00' }
    ]) {
      const result = await put(body);
      assert.equal(result.status, 200);
      assert.equal(result.data.notification_type, null);
      assert.equal(result.data.email, null);
    }
    assert.equal(mockNotifications.length, 0);
    assert.equal(mockNotificationEmails.length, 0);
  });

  test('[18] 異動與候補遞補同時發生：先寄異動通知給當下名單，候補者遞補後另收遞補信', async () => {
    seed({ capacity: 1 });
    const mail = fakeMailer();
    setMailer(mail.send);
    const promotions = [];
    waitlist.setMailer(async message => { promotions.push(message); return 'smtp'; });
    const result = await put({ ...original, capacity: 2, location: '體育館' });
    assert.equal(result.status, 200);
    assert.equal(result.data.notified_count, 2, '候補者（修改當下）也收到異動通知');
    assert.equal(mockRegistrations.find(r => r.user_id === 3).status, 'registered', '名額增加後遞補');
    assert.deepEqual(mail.sent.map(m => m.to).sort(), ['u1@example.test', 'u3@example.test']);
    assert.equal(promotions.length, 1);
    assert.equal(promotions[0].to, 'u3@example.test');
    assert.match(promotions[0].subject, /候補遞補成功/);
    assert.match(promotions[0].text, /活動地點：體育館/, '遞補信使用修改後的資訊');
  });
});
