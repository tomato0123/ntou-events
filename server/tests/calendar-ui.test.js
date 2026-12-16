const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function browser({ fetch, clipboard, href = 'http://127.0.0.1:8000/', token = '', calendar = true } = {}) {
  function makeNode(tag) {
    return {
      tag, children: [], listeners: {}, textContent: '', attributes: {}, dataset: {},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(name, listener) { this.listeners[name] = listener; },
      select() { this.selected = true; },
      focus() { this.focused = true; this.listeners.focus?.(); },
      close() { this.open = false; },
      showModal() { this.open = true; }
    };
  }
  const nodes = new Map();
  const get = selector => {
    if (!nodes.has(selector)) nodes.set(selector, makeNode(selector));
    return nodes.get(selector);
  };
  const location = new URL(href);
  const window = {
    location, NtouConfig: { apiBase: '/api' }, NtouSession: { getToken: () => token },
    addEventListener() {}
  };
  const context = vm.createContext({
    window, navigator: { clipboard },
    document: { createElement: makeNode, querySelector: get, querySelectorAll: () => [] },
    URL, URLSearchParams, AbortSignal, Intl, fetch, console
  });
  const run = filename => vm.runInContext(
    readFileSync(path.join(__dirname, '../..', filename), 'utf8'), context
  );
  if (calendar) run('calendar-link.js');
  return { get, run, window };
}

const event = {
  title: '海大 & #1', location: null, description: '說明；\n第二行 <測試>',
  starts_at: '2099-04-09T23:30:00+08:00', ends_at: '2099-04-10T08:30:00+08:00',
  is_published: true
};

test('US-12 共用預填連結正確編碼、保留跨日和換行，空值留白', () => {
  const { window } = browser();
  const url = new URL(window.NtouCalendar.buildUrl(event));
  assert.equal(url.origin, 'https://calendar.google.com');
  assert.equal(url.searchParams.get('text'), event.title);
  assert.equal(url.searchParams.get('details'), event.description);
  assert.equal(url.searchParams.get('location'), '');
  assert.equal(url.searchParams.get('dates'), '20990409T153000Z/20990410T003000Z');
  assert.equal(url.searchParams.get('stz'), 'Asia/Taipei');
  assert.equal(url.searchParams.get('etz'), 'Asia/Taipei');
  for (const description of [null, undefined]) {
    const result = new URL(window.NtouCalendar.buildUrl({ ...event, description }));
    assert.equal(result.searchParams.get('details'), '');
  }
  assert.equal(window.NtouCalendar.buildUrl({ ...event, is_published: false }), null);
  const html = readFileSync(path.join(__dirname, '../../event-detail.html'), 'utf8');
  assert.match(html, /id="google-calendar-link"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.doesNotMatch(window.NtouCalendar.instructions, /同步成功|已成功加入|已完成儲存/);
});

test('US-12 首頁訂閱可複製、檢查失敗後手動重試，獨立於公開活動列表', async () => {
  const checks = [];
  const copied = [];
  let failCopy = false;
  const goodCalendar = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
  const app = browser({
    clipboard: { async writeText(value) { if (failCopy) throw new Error(); copied.push(value); } },
    async fetch(url, options) {
      if (String(url).endsWith('/calendar.ics')) {
        checks.push(options);
        const index = checks.length;
        return {
          ok: index !== 1, headers: { get: () => index === 2 ? 'text/html' : 'text/calendar; charset=utf-8' },
          text: async () => index === 3 ? '<html></html>' : goodCalendar
        };
      }
      return { ok: true, json: async () => ({ data: [] }) };
    }
  });
  app.run('app.js');
  await new Promise(setImmediate);
  assert.match(app.get('#result-count').textContent, /共 0 場活動/);
  app.get('#subscribe-calendar').listeners.click();
  const [instructions, label, field, actions, copyResult, checkResult, notice] = app.get('#dialog-body').children;
  const [copy, check] = actions.children;
  assert.match(instructions.textContent, /透過網址/);
  assert.equal(label.htmlFor, field.id);
  assert.equal(field.readOnly, true);
  assert.match(notice.textContent, /本機網址無法讓 Google Calendar/);
  assert.equal(checks.length, 0);

  await copy.listeners.click();
  assert.deepEqual(copied, ['http://127.0.0.1:8000/api/calendar.ics']);
  assert.match(copyResult.textContent, /網址已複製/);
  failCopy = true;
  await copy.listeners.click();
  assert.equal(field.selected, true);
  assert.match(copyResult.textContent, /手動複製/);

  for (let i = 0; i < 3; i++) {
    await check.listeners.click();
    assert.match(checkResult.textContent, /暫時無法讀取/);
    assert.equal(check.textContent, '重新檢查');
    assert.equal(check.disabled, false);
  }
  await check.listeners.click();
  assert.match(checkResult.textContent, /來源可正常讀取/);
  assert.doesNotMatch(checkResult.textContent, /訂閱成功|同步成功/);
  assert.equal(checks.length, 4);
  assert.ok(checks.every(options => options.credentials === 'omit' && options.cache === 'no-store'));
  assert.match(app.get('#result-count').textContent, /共 0 場活動/);
});

test('US-12 我的報名只有符合條件的卡片可加入日曆，日曆錯誤不阻擋取消', async () => {
  const rows = [
    { status: 'registered', event },
    { status: 'waitlisted', event, waitlist_position: 2 },
    { status: 'cancelled', event },
    { status: 'registered', event: { ...event, is_published: false } },
    { status: 'registered', event: { ...event, ends_at: null } }
  ].map((row, index) => ({
    ...row, event: { ...row.event, location: '測試教室' },
    id: index + 1, registered_at: '2030-01-01T00:00:00Z'
  }));
  const byId = new Map(rows.map(row => [row.id, row]));
  const calls = [];
  const app = browser({ token: 'my-test-token', async fetch(url, options) {
    calls.push({ url, options });
    const id = Number(String(url).split('/').at(-1));
    return { ok: true, json: async () => id
      ? { data: { ...byId.get(id), status: 'cancelled' }, message: '已取消報名' }
      : { data: rows } };
  } });
  app.run('my-activities.js');
  await new Promise(setImmediate);
  const grid = app.get('#records-grid');
  const card = id => grid.children.find(item => item.children[3].textContent.endsWith('#' + id));
  const calendar = id => card(id).children.find(item => item.className === 'registration-calendar');
  const link = calendar(1).children[0];
  assert.equal(link.tag, 'a');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.match(link.href, /^https:\/\/calendar\.google\.com\//);
  for (const id of [2, 3, 4]) assert.equal(calendar(id), undefined);
  assert.match(card(2).children[0].children[0].textContent, /第 2 順位/);
  assert.match(calendar(5).children[0].textContent, /無法產生/);
  assert.equal(calendar(5).children[1].textContent, '重新載入報名紀錄');
  assert.equal(calls.length, 1, '產生日曆連結只使用本人的報名回應');

  card(5).children[4].children[1].listeners.click();
  await app.get('#confirm-cancel').listeners.click();
  assert.equal(calls[1].options.method, 'DELETE');
  assert.match(calls[1].url, /\/api\/users\/me\/registrations\/5$/);
  assert.equal(calendar(5), undefined);
  assert.match(app.get('#feedback').textContent, /已取消報名/);
});
