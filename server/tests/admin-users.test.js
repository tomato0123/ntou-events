// UI-07 使用者權限管理 API 測試（模擬資料，不連線資料庫）
// 對應 SRD US-06 測試方法、BFR-05、NFR-04、NFR-08。
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

process.env.USE_MOCK_DB = 'true';
process.env.JWT_SECRET = require('node:crypto').randomBytes(32).toString('hex');
const app = require('../index');
const { generateToken } = require('../auth-middleware');
const { mockUsers } = require('../registration-service');
const { mockRoleChangeLogs } = require('../user-role-service');
const { mockEvents } = require('../event-service');

const admin = { id: 1, name: '系統管理員', email: 'admin@example.test', role: 'admin' };
const manager = { id: 2, name: '陳小華', email: 'hua@example.test', role: 'event_manager' };
const student = { id: 3, name: '王小明', email: 'ming@example.test', role: 'user' };
const otherAdmin = { id: 4, name: '另一位管理員', email: 'admin2@example.test', role: 'admin' };

const eventInput = {
  title: '權限測試活動', description: '測試', organizer: '測試社團', location: '測試教室',
  category: 'lecture',
  starts_at: '2030-01-10T10:00:00Z', ends_at: '2030-01-10T12:00:00Z',
  registration_opens_at: '2029-12-01T00:00:00Z', registration_closes_at: '2030-01-09T00:00:00Z'
};

let base;
let server;

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test.beforeEach(() => {
  mockUsers.length = 0;
  mockUsers.push(
    { ...admin, campus_identity: 'staff', password_hash: 'secret-hash' },
    { ...manager, campus_identity: 'student' },
    { ...student, campus_identity: 'student' },
    { ...otherAdmin, campus_identity: 'staff' }
  );
  mockRoleChangeLogs.length = 0;
  mockEvents.length = 0;
});

const headers = user => ({
  'Content-Type': 'application/json',
  ...(user ? { Authorization: `Bearer ${generateToken(user)}` } : {})
});
const getUsers = (user, query = '') => fetch(`${base}/admin/users${query}`, { headers: headers(user) });
const setRole = (user, id, role) => fetch(`${base}/admin/users/${id}/role`, {
  method: 'PATCH', headers: headers(user), body: JSON.stringify({ role })
});
const createEvent = user => fetch(`${base}/events`, {
  method: 'POST', headers: headers(user), body: JSON.stringify(eventInput)
});

test('帳號查詢：僅系統管理員可使用，且不回傳密碼雜湊', async () => {
  for (const [user, expected] of [[null, 401], [student, 403], [manager, 403]]) {
    const res = await getUsers(user);
    assert.equal(res.status, expected);
    assert.deepEqual(Object.keys(await res.json()), ['error']);
  }

  const res = await getUsers(admin);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.data.length, 4);
  assert.equal(body.has_more, false);
  assert.deepEqual(Object.keys(body.data[0]), ['id', 'name', 'email', 'role', 'campus_identity']);
});

test('帳號查詢：依姓名或 Email 部分比對，關鍵字過長回傳 400', async () => {
  const byName = await (await getUsers(admin, '?search=' + encodeURIComponent('小明'))).json();
  assert.deepEqual(byName.data.map(u => u.id), [3]);
  const byEmail = await (await getUsers(admin, '?search=HUA@')).json();
  assert.deepEqual(byEmail.data.map(u => u.id), [2]);
  const none = await (await getUsers(admin, '?search=nobody')).json();
  assert.deepEqual(none.data, []);
  const tooLong = await getUsers(admin, '?search=' + 'a'.repeat(101));
  assert.equal(tooLong.status, 400);
});

test('授予與撤銷：成功後回傳結果並保存異動紀錄（操作者、對象、前後角色、時間）', async () => {
  const grant = await setRole(admin, 3, 'event_manager');
  assert.equal(grant.status, 200);
  const grantBody = await grant.json();
  assert.equal(grantBody.message, '已授予活動管理者權限');
  assert.equal(grantBody.data.role, 'event_manager');
  assert.equal(mockUsers.find(u => u.id === 3).role, 'event_manager');

  const revoke = await setRole(admin, 2, 'user');
  assert.equal(revoke.status, 200);
  assert.equal((await revoke.json()).message, '已撤銷活動管理者權限');

  assert.equal(mockRoleChangeLogs.length, 2);
  assert.deepEqual(
    mockRoleChangeLogs.map(({ operator_id, target_user_id, old_role, new_role }) =>
      ({ operator_id, target_user_id, old_role, new_role })),
    [
      { operator_id: 1, target_user_id: 3, old_role: 'user', new_role: 'event_manager' },
      { operator_id: 1, target_user_id: 2, old_role: 'event_manager', new_role: 'user' }
    ]
  );
  assert.ok(mockRoleChangeLogs.every(log => !Number.isNaN(Date.parse(log.changed_at))));
});

test('角色未改變時回傳未變更訊息，且不新增紀錄', async () => {
  const res = await setRole(admin, 2, 'event_manager');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).message, '該使用者已是活動管理者，權限未變更');
  assert.equal(mockRoleChangeLogs.length, 0);
});

test('拒絕：非管理員、系統管理員帳號、不存在帳號、不合法角色或編號', async () => {
  assert.equal((await setRole(null, 3, 'event_manager')).status, 401);
  assert.equal((await setRole(student, 3, 'event_manager')).status, 403);
  assert.equal((await setRole(manager, 3, 'event_manager')).status, 403);
  assert.equal((await setRole(admin, 4, 'user')).status, 404, '不可降權其他系統管理員');
  assert.equal((await setRole(admin, 999, 'event_manager')).status, 404, '不存在帳號');
  assert.equal((await setRole(admin, 3, 'admin')).status, 400, '不可授予 admin');
  assert.equal((await setRole(admin, '3abc', 'event_manager')).status, 400);
  assert.equal(mockUsers.find(u => u.id === 3).role, 'user', '被拒絕的請求不得改變角色');
  assert.equal(mockRoleChangeLogs.length, 0, '被拒絕的請求不得新增紀錄');
});

test('US-06：授權後可建立活動；撤銷後舊 Token 立即無法管理', async () => {
  const studentToken = student; // Token 內仍是舊角色 user
  assert.equal((await createEvent(studentToken)).status, 403, '授權前不可建立');
  assert.equal((await setRole(admin, 3, 'event_manager')).status, 200);
  assert.equal((await createEvent(studentToken)).status, 201, '授權後以舊 Token 也能依目前角色建立');

  const managerToken = manager; // Token 內仍是 event_manager
  assert.equal((await setRole(admin, 2, 'user')).status, 200);
  assert.equal((await createEvent(managerToken)).status, 403, '撤銷後舊 Token 不可建立活動');
});

test('管理員本身被降為一般使用者後，舊 Token 不可再使用權限管理', async () => {
  mockUsers.find(u => u.id === 1).role = 'user';
  assert.equal((await getUsers(admin)).status, 403);
  assert.equal((await setRole(admin, 3, 'event_manager')).status, 403);
});

test('異動紀錄查詢：僅系統管理員可查看，依時間新到舊', async () => {
  await setRole(admin, 3, 'event_manager');
  await setRole(admin, 3, 'user');

  assert.equal((await fetch(`${base}/admin/role-changes`, { headers: headers(manager) })).status, 403);
  const res = await fetch(`${base}/admin/role-changes`, { headers: headers(admin) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const { data } = await res.json();
  assert.equal(data.length, 2);
  assert.equal(data[0].new_role, 'user');
  assert.deepEqual(data[0].operator, { id: 1, name: '系統管理員', email: 'admin@example.test' });
  assert.deepEqual(data[0].target, { id: 3, name: '王小明', email: 'ming@example.test' });
});
