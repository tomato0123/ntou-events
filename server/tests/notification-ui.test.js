const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../..');
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const event = id => ({ id, title: '活動 ' + id, description: '說明', location: '教室', category: 'lecture',
  registration_opens_at: '2031-01-01T00:00:00Z', registration_closes_at: '2031-01-02T00:00:00Z',
  starts_at: '2031-01-03T02:00:00Z', ends_at: '2031-01-03T04:00:00Z', is_published: true, capacity: null });
const delivery = changes => ({ pending: 0, sent: 0, logged: 0, failed: 0, failures: [],
  mail: { transport: 'gmail', configured: true }, ...changes });

async function browser(t, page, fetch) {
  const dom = new JSDOM(fs.readFileSync(path.join(root, page + '.html'), 'utf8'), {
    url: 'https://events.example.test/' + page + '.html', runScripts: 'outside-only'
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  let token = 'test.' + Buffer.from(JSON.stringify({ id: 1, role: 'event_manager' })).toString('base64url') + '.signature';
  w.NtouConfig = { apiBase: '/api' };
  w.NtouSession = { getToken: () => token,
    clear() { token = ''; w.dispatchEvent(new w.Event('ntou:session-change')); } };
  w.NtouAccount = { refresh() {}, loginHref: () => 'login.html?return=notifications.html' };
  w.fetch = fetch;
  const timers = new Map(); let timerId = 0;
  w.setTimeout = (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; };
  w.clearTimeout = id => timers.delete(id);
  w.eval(fs.readFileSync(path.join(root, page + '.js'), 'utf8'));
  await flush();
  return { w, get: selector => w.document.querySelector(selector), timers,
    changeToken(value) { token = value; w.dispatchEvent(new w.Event('ntou:session-change')); } };
}

async function editor(t, mailFetch) {
  const calls = [];
  const app = await browser(t, 'event-form', async (url, options = {}) => {
    calls.push({ url, options });
    if (url.includes('/notification-emails')) return mailFetch(url, options);
    if (url === '/api/users/me') return response({ id: 1, role: 'event_manager', name: '負責人' });
    if (url === '/api/categories') return response({ data: [{ value: 'lecture', label: '講座' }] });
    if (url === '/api/manage/events') return response({ data: [event(101), event(102)] });
    if (url.startsWith('/api/manage/events/')) return response(event(Number(url.split('/').at(-1))));
    throw Error('Unexpected URL ' + url);
  });
  app.select = async id => { app.get('#event-picker').value = String(id);
    app.get('#event-picker').dispatchEvent(new app.w.Event('change')); await flush(); };
  await app.select(101);
  return { ...app, calls };
}

test('US-09 寄信未設定或開發模式時，沒有通知也會顯示實際狀態', async t => {
  let state = delivery({ mail: { transport: 'console', configured: true } });
  const app = await editor(t, async () => response({ data: state }));
  assert.equal(app.get('#email-status-panel').hidden, false);
  assert.match(app.get('#email-service-status').textContent, /不會寄出真實 Email/);
  assert.match(app.get('#email-status').textContent, /目前沒有/);
  state = delivery({ failed: 1, failures: [{ last_error: '未設定服務' }], mail: { transport: 'gmail', configured: false } });
  app.get('#email-refresh').click(); await flush();
  assert.match(app.get('#email-service-status').textContent, /尚未設定完成/);
  assert.equal(app.get('#email-retry').disabled, true);
});

test('US-09 狀態讀取失敗仍有提示，可手動重新整理恢復', async t => {
  let failed = true;
  const app = await editor(t, async () => failed ? response({ error: '稍後再試' }, 503) : response({ data: delivery({ sent: 2 }) }));
  assert.equal(app.get('#email-status-panel').hidden, false);
  assert.match(app.get('#email-status').textContent, /暫時無法確認/);
  assert.equal(app.get('#email-refresh').disabled, false);
  failed = false; app.get('#email-refresh').click(); await flush();
  assert.match(app.get('#email-status').textContent, /已送交郵件服務 2 封/);
  assert.doesNotMatch(app.get('#email-status').textContent, /暫時無法確認/);
});

test('US-09 待寄狀態自動更新，全部寄出後停止輪詢', async t => {
  let state = delivery({ pending: 2 });
  const app = await editor(t, async () => response({ data: state }));
  assert.match(app.get('#email-status').textContent, /自動重試中 2 封/);
  const [timer] = app.timers.values(); assert.equal(timer.ms, 10000);
  state = delivery({ sent: 2 }); await timer.fn(); await flush();
  assert.match(app.get('#email-status').textContent, /已送交郵件服務 2 封/);
  assert.equal(app.timers.size, 0);
});

test('US-09 重試結果仍失敗時不顯示寄出成功，網路失敗後可再操作', async t => {
  let fail = true;
  const state = delivery({ failed: 1, failures: [{ user_name: '測試同學', last_error: '服務無法連線' }] });
  const app = await editor(t, async (url, options) => {
    if (options.method === 'POST') { if (fail) throw Error('offline'); return response({ data: { status: state } }); }
    return response({ data: state });
  });
  app.get('#email-retry').click(); await flush();
  assert.match(app.get('#email-status').textContent, /重新寄送失敗/);
  assert.equal(app.get('#email-retry').disabled, false);
  fail = false; app.get('#email-retry').click(); await flush();
  assert.match(app.get('#email-status').textContent, /寄送失敗 1 封/);
  assert.equal(app.get('#email-retry').disabled, false);
});

test('US-09 切換活動時，前一活動延遲的重試結果不會覆蓋新活動', async t => {
  const late = deferred();
  const app = await editor(t, async (url, options) => options.method === 'POST' ? late.promise : response({ data:
    url.includes('/101/') ? delivery({ failed: 1, failures: [] }) : delivery({ sent: 7 }) }));
  app.get('#email-retry').click(); await flush();
  await app.select(102);
  late.resolve(response({ data: { status: delivery({ sent: 999 }) } })); await flush();
  assert.match(app.get('#email-status').textContent, /已送交郵件服務 7 封/);
  assert.doesNotMatch(app.get('#email-status').textContent, /999/);
  assert.equal(app.get('#email-refresh').disabled, false);
});

test('US-09 登出後延遲回應不得恢復管理介面與寄送狀態', async t => {
  const late = deferred(); let defer = false;
  const app = await editor(t, async () => defer ? late.promise : response({ data: delivery({ pending: 1 }) }));
  defer = true; app.get('#email-refresh').click(); await flush();
  app.w.NtouSession.clear(); await flush();
  late.resolve(response({ data: delivery({ sent: 999 }) })); await flush();
  assert.equal(app.get('#editor-panel').hidden, true);
  assert.equal(app.get('#email-status-panel').hidden, true);
  assert.equal(app.get('#email-status').textContent, '');
  assert.equal(app.timers.size, 0);
});

test('US-09 通知查詢離線可重新整理，通知內容只以文字顯示', async t => {
  let offline = true;
  const app = await browser(t, 'notifications', async () => {
    if (offline) throw Error('offline');
    return response({ unread_count: 1, data: [{ id: 1, title: '<img src=x onerror=alert(1)>',
      message: '時間調整', created_at: '2031-01-01T00:00:00Z', read_at: null }] });
  });
  assert.match(app.get('#status').textContent, /無法連線/);
  assert.equal(app.get('#refresh-notifications').disabled, false);
  offline = false; app.get('#refresh-notifications').click(); await flush();
  assert.match(app.get('#notification-list').textContent, /<img/);
  assert.equal(app.get('#notification-list img'), null);
  assert.equal(app.get('#read-all').hidden, false);
});

test('US-09 切換帳號後舊通知與舊 401 回應不會影響新帳號', async t => {
  const old = deferred(); let calls = 0;
  const app = await browser(t, 'notifications', async () => ++calls === 1 ? old.promise : response({ unread_count: 0,
    data: [{ id: 2, title: '新帳號通知', message: '新內容', created_at: '2031-01-01T00:00:00Z', read_at: '2031-01-01T00:01:00Z' }] }));
  app.changeToken('new-account-token'); await flush();
  old.resolve(response({ error: 'old expired' }, 401)); await flush();
  assert.equal(app.w.NtouSession.getToken(), 'new-account-token');
  assert.match(app.get('#notification-list').textContent, /新帳號通知/);
  assert.doesNotMatch(app.get('#status').textContent, /失效/);
});

test('US-09 已載入的通知在切換帳號時立即清除，不等待新查詢完成', async t => {
  const next = deferred(); let calls = 0;
  const app = await browser(t, 'notifications', async () => ++calls === 1 ? response({ unread_count: 1,
    data: [{ id: 1, title: '原帳號私人通知', message: '舊內容', created_at: '2031-01-01T00:00:00Z', read_at: null }] }) : next.promise);
  assert.match(app.get('#notification-list').textContent, /原帳號/);
  app.changeToken('next-account');
  assert.equal(app.get('#notification-list').textContent, '');
  assert.equal(app.get('#read-all').hidden, true);
  next.resolve(response({ unread_count: 0, data: [] })); await flush();
  assert.match(app.get('#notification-list').textContent, /目前沒有通知/);
});
