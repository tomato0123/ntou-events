const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mockEvents } = require('../event-service');
const { mockRegistrations, mockUsers } = require('../registration-service');
const { generateToken } = require('../auth-middleware');
const app = require('../index');

test('US-10：出席登記、後續查詢、異動追溯與目前角色權限', async t => {
  const previousMockMode = process.env.USE_MOCK_DB;
  const previousSecret = process.env.JWT_SECRET;
  process.env.USE_MOCK_DB = 'true';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  const owner = { id: 1, role: 'event_manager' };
  const other = { id: 2, role: 'event_manager' };
  const admin = { id: 3, role: 'admin' };
  const member = { id: 4, role: 'user' };
  mockUsers.push(owner, other, admin, member);
  const ended = new Date(Date.now() - 1000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();
  mockEvents.push({ id: 11, manager_id: owner.id, ends_at: ended },
    { id: 12, manager_id: owner.id, ends_at: future }, { id: 13, manager_id: null, ends_at: ended });
  mockRegistrations.push(
    { id: 21, event_id: 11, user_id: member.id, status: 'registered' },
    { id: 22, event_id: 11, user_id: member.id, status: 'cancelled' },
    { id: 23, event_id: 12, user_id: member.id, status: 'registered' },
    { id: 24, event_id: 13, user_id: other.id, status: 'registered' },
    { id: 25, event_id: 11, user_id: other.id, status: 'waitlisted' }
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    for (const [name, value] of Object.entries({ USE_MOCK_DB: previousMockMode, JWT_SECRET: previousSecret })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    mockUsers.length = mockEvents.length = mockRegistrations.length = 0;
  });

  const base = `http://127.0.0.1:${server.address().port}/api`;
  const tokens = new Map([owner, other, admin, member].map(user => [user, generateToken(user)]));
  const request = async (path, user, expected, body) => {
    const headers = user ? { Authorization: `Bearer ${tokens.get(user)}` } : {};
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, {
      method: body ? 'PATCH' : 'GET', headers, body: body && JSON.stringify(body)
    });
    assert.equal(response.status, expected, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const json = await response.json();
    if (expected >= 400) assert.deepEqual(Object.keys(json), ['error']);
    return json;
  };
  const path = (event = 11, registration = 21) => `/events/${event}/registrations/${registration}/attendance`;
  const present = { attendance_status: 'present' };
  const absent = { attendance_status: 'absent' };

  assert.deepEqual((await request(`${path()}/changes`, owner, 200)).data, []);
  const roster = await request('/events/11/registrations', owner, 200);
  assert.equal(roster.attendance_open, true);
  assert.equal(roster.data.find(row => row.registration_id === 21).attendance_status, null);
  assert.equal((await request('/events/12/registrations', owner, 200)).attendance_open, false);
  for (const [user, expected] of [[null, 401], [member, 403], [other, 403]]) {
    await request(path(), user, expected, present);
    await request(`${path()}/changes`, user, expected);
  }
  await request(path(11, '21x'), owner, 400, present);
  await request(path(), owner, 400, { attendance_status: null });
  await request(path(12, 21), owner, 404, present);
  await request(path(12, 23), owner, 409, present);
  await request(path(11, 22), owner, 409, present);
  await request(path(11, 25), owner, 409, present);
  await request(path(13, 24), owner, 403, present);
  await request(path(13, 24), admin, 200, absent);

  assert.deepEqual((await request(path(), owner, 200, { ...present, operator_id: 99 })).data,
    { registration_id: 21, attendance_status: 'present' });
  await request(path(), admin, 200, absent);
  await request(path(), admin, 200, absent);
  assert.equal((await request('/events/11/registrations', owner, 200)).data
    .find(row => row.registration_id === 21).attendance_status, 'absent');
  const personal = (await request('/users/me/registrations', member, 200)).data;
  assert.deepEqual(personal.map(row => [row.id, row.attendance_status]), [[21, 'absent'], [22, null], [23, null]]);

  const history = (await request(`${path()}/changes`, owner, 200)).data;
  assert.ok(history.every(row => Number.isFinite(Date.parse(row.changed_at))));
  assert.deepEqual(history.map(({ operator_id, old_status, new_status }) => [operator_id, old_status, new_status]),
    [[admin.id, 'present', 'absent'], [owner.id, null, 'present']]);
  owner.role = 'user';
  await request(path(), owner, 403, present);
  await request(`${path()}/changes`, owner, 403);
});
