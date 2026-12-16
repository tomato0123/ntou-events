const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness(geocode) {
  const created = [];
  function node() {
    return { hidden: true, textContent: '', children: [], handlers: {},
      append(child) { this.children.push(child); },
      addEventListener(name, callback) { this.handlers[name] = callback; }, remove() {} };
  }
  const sdk = {
    Map: class { setCenter() {} setZoom() {} fitBounds() {} },
    InfoWindow: class { close() {} setContent(content) { context.popup = content; } open() {} },
    Geocoder: class { geocode(input) { return geocode(input); } },
    AdvancedMarkerElement: class {
      constructor(options) { Object.assign(this, options); created.push(this); }
      addListener(name, callback) { this.click = callback; }
    },
    LatLngBounds: class { extend() {} }
  };
  const context = { window: { NtouConfig: { apiBase: '/api' } }, URL, URLSearchParams,
    AbortSignal, setTimeout, clearTimeout, google: { maps: { ...sdk, importLibrary: async () => sdk } },
    fetch: async () => ({ ok: true, json: async () => ({ browserKey: 'test-only' }) }),
    document: { createElement: node, head: { append() { context.window.ntouMapsReady(); } } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../event-map.js'), 'utf8'), context);
  const canvas = node(), status = node(), retry = node(), selected = [];
  const controller = context.window.NtouEventMap.create({ canvas, status, retry,
    onSelect: id => selected.push(id), formatTime: () => '台北時間' });
  return { context, controller, canvas, status, retry, created, selected };
}
const event = (id, location = '海洋大學') => ({ id, title: `活動${id}`, location });
const point = (lat = 25, lng = 121) => ({ results: [{ geometry: {
  location: { lat: () => lat, lng: () => lng }
} }] });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('US-13：列表模式及空結果不呼叫 Google；單一標記開啟原有詳情', async () => {
  let calls = 0;
  const h = harness(async () => { calls++; return point(); });
  h.controller.update([event(1)], { visible: false });
  h.controller.update([]);
  await flush();
  assert.equal(calls, 0);
  assert.match(h.status.textContent, /沒有符合/);
  h.controller.update([event(1)]);
  await flush();
  assert.equal(h.created.length, 1);
  h.created[0].click();
  assert.deepEqual(h.selected, [1]);
});

test('US-13：同址只定位一次；同座標多活動保留每一個詳情按鈕且不解析 HTML', async () => {
  const calls = [];
  const h = harness(async input => { calls.push(input.address); return point(); });
  h.controller.update([event(1), event(2), { ...event(3, '另一間教室'), title: '<img onerror=alert(1)>' }]);
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(h.created.length, 1);
  h.created[0].click();
  assert.equal(h.context.popup.children.length, 3);
  assert.match(h.context.popup.children[2].textContent, /<img onerror=alert\(1\)>/);
  h.context.popup.children[2].handlers.click();
  assert.deepEqual(h.selected, [3]);
  const groups = h.context.window.NtouEventMap.groupPositions([
    { position: { lat: 1, lng: 2 }, events: [event(1), event(2)] },
    { position: { lat: 1, lng: 2 }, events: [event(3)] }
  ]);
  assert.equal(groups[0].events.length, 3);
  assert.match(h.status.textContent, /已標示 3 場/);
});

test('US-13：過期定位不得覆蓋新搜尋，地圖失敗與重試不變更活動', async () => {
  let finish;
  const h = harness(input => input.address === '舊地址'
    ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(point(26, 122)));
  h.controller.update([event(1, '舊地址')]);
  await flush();
  h.controller.update([event(2, '新地址')]);
  await flush();
  finish(point());
  await flush();
  assert.equal(h.created.length, 1);
  h.created[0].click();
  assert.deepEqual(h.selected, [2]);
  h.context.window.gm_authFailure();
  assert.equal(h.canvas.hidden, true);
  assert.equal(h.created[0].map, null);
  assert.equal(h.retry.hidden, false);
  await h.retry.handlers.click();
  await flush();
  assert.match(h.status.textContent, /無法載入/);
});

test('US-13：無效地點不假造校園座標，部分定位失敗可重試', async () => {
  const h = harness(async input => input.address === '找不到'
    ? { results: [] } : point());
  h.controller.update([event(1), event(2, '找不到'), event(3, '')]);
  await flush();
  assert.equal(h.created.length, 1);
  assert.match(h.status.textContent, /已標示 1 場.*2 場地點無法定位/);
  assert.equal(h.retry.hidden, false);
});

test('US-13 HTTP：預設不公開 key、明確啟用才提供；沿用公開活動過濾', async t => {
  process.env.USE_MOCK_DB = 'true';
  const app = require('../index');
  const { mockEvents } = require('../event-service');
  mockEvents.push({ ...event(1), is_published: true, category: 'other',
    starts_at: '2030-01-01T00:00:00Z', ends_at: '2030-01-01T01:00:00Z' },
  { ...event(2), is_published: false });
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => { server.close(); mockEvents.length = 0;
    delete process.env.GOOGLE_MAPS_BROWSER_KEY; delete process.env.GOOGLE_MAPS_BROWSER_KEY_ENABLED; });
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.GOOGLE_MAPS_BROWSER_KEY = 'restricted-browser-test-only';
  delete process.env.GOOGLE_MAPS_BROWSER_KEY_ENABLED;
  let response = await fetch(`${base}/api/maps/config`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).browserKey, '');
  process.env.GOOGLE_MAPS_BROWSER_KEY_ENABLED = 'true';
  assert.equal((await (await fetch(`${base}/api/maps/config`)).json()).browserKey, 'restricted-browser-test-only');
  assert.deepEqual((await (await fetch(`${base}/api/events`)).json()).data.map(x => x.id), [1]);
  assert.equal((await fetch(`${base}/api/events/2`)).status, 404);
  for (const file of ['event-map.js', 'event-map.css']) {
    assert.equal((await fetch(`${base}/${file}`)).status, 200);
  }
  assert.equal((await fetch(`${base}/server/.env`)).status, 404);
});
