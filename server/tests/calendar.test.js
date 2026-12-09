const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mockEvents } = require('../event-service');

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
    { ...event, id: 104, title: '無效時間', ends_at: event.starts_at });

  const base = 'http://127.0.0.1:' + server.address().port;
  const subscription = base + '/api/calendar.ics';
  const response = await fetch(subscription);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/calendar; charset=utf-8$/i);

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

  event.title = '更新後的名稱';
  event.starts_at = '2030-04-09T16:00:00+08:00';
  const updated = await (await fetch(subscription)).text();
  assert.match(updated, /^UID:event-101@tomato0123\.ntou-events$/m);
  assert.match(updated, /^SUMMARY:更新後的名稱$/m);
  assert.match(updated, /^DTSTART:20300409T080000Z$/m);

  event.is_published = false;
  const empty = await fetch(subscription);
  assert.equal(empty.status, 200);
  assert.doesNotMatch(await empty.text(), /^BEGIN:VEVENT$/m);
});
