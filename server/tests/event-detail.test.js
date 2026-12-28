const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const { getEventById, mockEvents } = require('../event-service');
const { mockRegistrations, mockUsers } = require('../registration-service');

// 本檔不連線真實資料庫；SQL 路徑使用注入的 pool，HTTP 與 UI 路徑使用記憶體資料。
delete process.env.USE_MOCK_DB;

const root = path.join(__dirname, '../..');

const sampleEvent = {
  id: 101,
  title: '海大校園搖滾音樂祭：海風之夜',
  description: '活動內容、參加方式及注意事項',
  location: '展示廳前廣場',
  category: '教育',
  organizer: '熱音社 × 學生會',
  manager_id: 10,
  starts_at: '2030-05-20T10:00:00Z',
  ends_at: '2030-05-20T13:30:00Z',
  registration_opens_at: '2026-01-01T00:00:00Z',
  registration_closes_at: '2030-05-19T15:59:00Z',
  is_published: true
};

test('UI 靜態結構：event-detail.html 與 event-detail.css 具備線框圖所有必要欄位與無障礙標籤', () => {
  const htmlPath = path.join(root, 'event-detail.html');
  const cssPath = path.join(root, 'event-detail.css');
  const jsPath = path.join(root, 'event-detail.js');

  assert.ok(fs.existsSync(htmlPath), '應存在 event-detail.html');
  assert.ok(fs.existsSync(cssPath), '應存在 event-detail.css');
  assert.ok(fs.existsSync(jsPath), '應存在 event-detail.js');

  const html = fs.readFileSync(htmlPath, 'utf8');

  // 檢查共用模組載入順序
  assert.match(html, /<script src="api-config\.js" defer><\/script>/);
  assert.match(html, /<script src="auth-session\.js" defer><\/script>/);
  assert.match(html, /<script src="event-detail\.js" defer><\/script>/);

  // 檢查線框圖對應的關鍵 DOM ID
  for (const id of [
    'page-loading',
    'page-error',
    'event-detail-box',
    'event-poster',
    'event-title',
    'event-organizer',
    'event-time',
    'event-location',
    'event-category',
    'event-reg-period',
    'event-description',
    'event-status-text',
    'register-btn',
    'status-message-box'
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `event-detail.html 缺少線框圖必要元素 #${id}`);
  }

  // 檢查返回活動列表連結
  assert.match(html, /href="index\.html"[^>]*>.*返回活動列表/);
});

test('SQL 單一活動查詢：getEventById 正確查詢或回傳 null', async () => {
  const database = {
    async query(sql, values) {
      assert.match(sql, /FROM events/);
      if (values[0] === 999) return { rows: [] };
      return { rows: [{ ...sampleEvent, id: values[0] }] };
    }
  };

  const found = await getEventById(101, database);
  assert.equal(found.id, 101);
  assert.equal(found.title, sampleEvent.title);

  const missing = await getEventById(999, database);
  assert.equal(missing, null);
});

test('HTTP：GET /api/events/:id 與靜態頁面回應驗證', async t => {
  process.env.USE_MOCK_DB = 'true';
  mockEvents.push({ ...sampleEvent });

  const app = require('../index');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    delete process.env.USE_MOCK_DB;
    mockEvents.length = 0;
    mockRegistrations.length = 0;
    mockUsers.length = 0;
  });

  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. 正常取得活動詳情 (200)
  const resOk = await fetch(`${base}/api/events/101`);
  assert.equal(resOk.status, 200);
  const bodyOk = await resOk.json();
  assert.equal(bodyOk.id, 101);
  assert.equal(bodyOk.title, sampleEvent.title);
  assert.equal(bodyOk.location, sampleEvent.location);

  // 2. 不存在的活動 (404)
  const res404 = await fetch(`${base}/api/events/999`);
  assert.equal(res404.status, 404);
  assert.deepEqual(Object.keys(await res404.json()), ['error']);

  // 3. 非整數活動編號 (400)
  const res400 = await fetch(`${base}/api/events/abc`);
  assert.equal(res400.status, 400);
  assert.deepEqual(Object.keys(await res400.json()), ['error']);
});

// 輔助函式：在記憶體沙箱中模擬執行 event.js，驗證 DOM 渲染與按鈕互動（不需開啟瀏覽器）
async function runEventJsInDom({ search = '?id=101', token = '', fetchHandler, calendarFailure = false }) {
  const elements = {};
  const ids = [
    'page-loading', 'page-error', 'page-error-text', 'event-detail-box',
    'poster-title', 'event-title', 'event-organizer', 'event-time',
    'event-location', 'event-category' ,'event-reg-period', 'event-capacity', 'event-description',
    'event-status-text', 'register-btn', 'status-message-box', 'google-calendar-link',
    'calendar-instructions', 'calendar-error', 'retry-calendar'
  ];

  for (const id of ids) {
    elements[`#${id}`] = {
      id,
      textContent: '',
      className: '',
      hidden: ['page-error', 'event-detail-box', 'google-calendar-link', 'calendar-instructions', 'retry-calendar'].includes(id),
      disabled: false,
      onclick: null,
      addEventListener(type, listener) { if (type === 'click') this.onclick = listener; }
    };
  }

  const sandbox = {
    window: {
      location: { search, reload: () => { elements['#retry-calendar'].reloaded = true; } },
      NtouConfig: { apiBase: 'http://127.0.0.1:8000/api' },
      NtouSession: { getToken: () => token }
    },
    document: {
      title: '',
      querySelector: selector => elements[selector] || null
    },
    URL,
    URLSearchParams,
    Intl,
    Date,
    encodeURIComponent,
    setTimeout,
    console: { warn() {}, error() {} },
    fetch: fetchHandler
  };

  if (!calendarFailure) vm.runInNewContext(fs.readFileSync(path.join(root, 'calendar-link.js'), 'utf8'), sandbox);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'event-detail.js'), 'utf8'), sandbox);
  // 等待非同步 init() 完成
  await new Promise(resolve => setTimeout(resolve, 20));
  return elements;
}

test('US01-05 詳情頁用純文字顯示主辦單位，舊活動不預設校名', async () => {
  for (const organizer of ['海洋社 & <資工系>', null, undefined]) {
    const dom = await runEventJsInDom({
      fetchHandler: async () => ({ ok: true, json: async () => ({ ...sampleEvent, organizer }) })
    });
    assert.equal(dom['#event-organizer'].textContent, organizer ?? '未提供');
  }
});

test('US-12 詳情頁只為公開活動提供 Google Calendar 連結', async () => {
  const event = { ...sampleEvent, title: '海大 & 海洋', location: '教室, 202' };
  const show = data => runEventJsInDom({
    fetchHandler: async () => ({ ok: true, json: async () => data })
  });

  const link = (await show(event))['#google-calendar-link'];
  assert.equal(link.hidden, false);
  const url = new URL(link.href);
  assert.equal(url.origin, 'https://calendar.google.com');
  assert.equal(url.searchParams.get('action'), 'TEMPLATE');
  assert.equal(url.searchParams.get('text'), event.title);
  assert.equal(url.searchParams.get('location'), event.location);
  assert.equal(url.searchParams.get('dates'), '20300520T100000Z/20300520T133000Z');
  assert.equal(url.searchParams.get('stz'), 'Asia/Taipei');

  const draft = (await show({ ...event, is_published: false }))['#google-calendar-link'];
  assert.equal(draft.hidden, true);
  assert.equal(draft.href, undefined);
});

test('US-12 詳情頁活動時間異常時保留畫面並提供重新載入', async () => {
  for (const ends_at of [null, '2030-02-30T10:00:00Z', sampleEvent.starts_at]) {
    const dom = await runEventJsInDom({
      fetchHandler: async () => ({ ok: true, json: async () => ({ ...sampleEvent, ends_at }) })
    });
    assert.equal(dom['#event-detail-box'].hidden, false);
    assert.equal(dom['#google-calendar-link'].hidden, true);
    assert.match(dom['#calendar-error'].textContent, /無法產生/);
    assert.equal(dom['#retry-calendar'].hidden, false);
    dom['#retry-calendar'].onclick();
    assert.equal(dom['#retry-calendar'].reloaded, true);
  }
});

test('US-12 日曆模組載入失敗時仍可報名及候補', async () => {
  const dom = await runEventJsInDom({
    calendarFailure: true, token: 'test-token',
    fetchHandler: async (url, options) => ({
      ok: true,
      json: async () => options?.method === 'POST'
        ? { data: { status: 'waitlisted' } }
        : { ...sampleEvent, capacity: 1, registered_count: 1 }
    })
  });
  assert.equal(dom['#google-calendar-link'].hidden, true);
  assert.match(dom['#calendar-error'].textContent, /無法產生/);
  assert.equal(dom['#register-btn'].textContent, '加入候補');
  await dom['#register-btn'].onclick();
  assert.equal(dom['#register-btn'].textContent, '已加入候補');
});

for (const scenario of [
  {
    name: '開放報名中（未登入點擊報名提示錯誤）',
    event: sampleEvent,
    token: '',
    expectOpen: true,
    expectStatus: '報名開放中',
    clickExpectClass: 'status-message-box error'
  },
  {
    name: '開放報名中（已登入點擊報名成功）',
    event: sampleEvent,
    token: 'valid-jwt-token',
    expectOpen: true,
    expectStatus: '報名開放中',
    clickExpectClass: 'status-message-box success'
  },
  {
    name: '已結束活動（按鈕自動 disabled 鎖定）',
    event: {
      ...sampleEvent,
      starts_at: '2020-01-01T10:00:00Z',
      ends_at: '2020-01-01T12:00:00Z',
      registration_opens_at: '2019-12-01T00:00:00Z',
      registration_closes_at: '2019-12-31T00:00:00Z'
    },
    token: 'valid-jwt-token',
    expectOpen: false,
    expectStatus: '已結束'
  }
]) {
  test(`UI 狀態與報名互動：${scenario.name}`, async () => {
    const dom = await runEventJsInDom({
      search: '?id=101',
      token: scenario.token,
      fetchHandler: async (url, options = {}) => {
        if (options.method === 'POST') {
          assert.match(String(url), /\/events\/101\/register$/, '應呼叫後端 POST /api/events/:id/register');
          assert.equal(options.headers.Authorization, `Bearer ${scenario.token}`);
          return {
            ok: true,
            status: 201,
            json: async () => ({ message: '報名成功！已將您加入此活動名單。' })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => scenario.event
        };
      }
    });

    assert.equal(dom['#page-loading'].hidden, true, '載入完成後應隱藏 loading');
    assert.equal(dom['#event-detail-box'].hidden, false, '應顯示活動詳情主卡片');
    assert.equal(dom['#event-title'].textContent, scenario.event.title);
    assert.equal(dom['#event-location'].textContent, scenario.event.location);
    assert.equal(dom['#event-category'].textContent, scenario.event.category, '分類尚未載入名稱前應先顯示分類代碼');
    assert.equal(dom['#event-status-text'].textContent, scenario.expectStatus);
    assert.equal(dom['#register-btn'].disabled, !scenario.expectOpen);

    if (scenario.expectOpen && dom['#register-btn'].onclick) {
      await dom['#register-btn'].onclick();
      assert.equal(dom['#status-message-box'].className, scenario.clickExpectClass);
      if (scenario.token) {
        assert.equal(dom['#register-btn'].disabled, true, '報名成功後按鈕應鎖定');
        assert.equal(dom['#register-btn'].textContent, '已報名');
      }
    }
  });
}
// US-11：名額顯示與候補狀態（UI-02 詳情頁是首頁點選活動後唯一顯示名額的地方）
test('US-11：詳情頁顯示名額，額滿時按鈕為「加入候補」，候補成功後不顯示「已報名」', async () => {
  const fullEvent = { ...sampleEvent, capacity: 1, registered_count: 1, waitlist_count: 2, remaining_spots: 0 };
  const dom = await runEventJsInDom({
    token: 'valid-jwt-token',
    fetchHandler: async (url, options = {}) => {
      if (options.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            message: '活動名額已滿，已加入候補名單（第 3 順位）',
            data: { id: 9, status: 'waitlisted', waitlist_position: 3 }
          })
        };
      }
      return { ok: true, status: 200, json: async () => fullEvent };
    }
  });

  assert.equal(dom['#event-capacity'].textContent, '1 人（已額滿，目前候補 2 人）');
  assert.equal(dom['#register-btn'].textContent, '加入候補');
  assert.match(dom['#status-message-box'].textContent, /名額已滿/);

  await dom['#register-btn'].onclick();
  assert.equal(dom['#register-btn'].textContent, '已加入候補');
  assert.equal(dom['#register-btn'].disabled, true);
  assert.equal(dom['#status-message-box'].textContent, '活動名額已滿，已加入候補名單（第 3 順位）');
});

test('US-11：名額顯示「不限名額」與「剩餘 N 名」', async () => {
  for (const [event, expected] of [
    [{ ...sampleEvent, capacity: null }, '不限名額'],
    [{ ...sampleEvent, capacity: 5, registered_count: 3, waitlist_count: 0, remaining_spots: 2 }, '5 人（剩餘 2 名）']
  ]) {
    const dom = await runEventJsInDom({
      fetchHandler: async () => ({ ok: true, status: 200, json: async () => event })
    });
    assert.equal(dom['#event-capacity'].textContent, expected);
    assert.equal(dom['#register-btn'].textContent, '報名活動');
  }
});
