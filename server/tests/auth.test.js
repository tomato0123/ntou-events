// US-02 校園帳號服務測試（模擬資料，不連線資料庫、不寄出真實信件）
// 對應 SRD US-02 測試方法、BFR-01、BFR-03、NFR-03。
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const jwt = require('jsonwebtoken');

process.env.USE_MOCK_DB = 'true';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS = 'mail.ntou.edu.tw,ntou.edu.tw';
process.env.PUBLIC_APP_URL = 'http://127.0.0.1:8000';
process.env.MAIL_TRANSPORT = 'console';
const app = require('../index');
const { hashPassword, verifyPassword, verifyEmail, mockVerificationTokens } = require('../auth-service');
const { sentMails } = require('../mail-adapter');
const { mockUsers, mockRegistrations } = require('../registration-service');
const { mockEvents } = require('../event-service');

let base;
let server;
const student = {
  name: '王小明', email: 'Ming@Mail.NTOU.edu.tw', password: 'correct horse battery',
  campus_identity: 'student', gender: '男'
};

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => new Promise(resolve => server.close(resolve)));
test.beforeEach(() => {
  mockUsers.length = 0;
  mockVerificationTokens.length = 0;
  sentMails.length = 0;
  mockRegistrations.length = 0;
  mockEvents.length = 0;
  const now = Date.now();
  mockEvents.push({ id: 301, title: '測試活動', description: '說明', location: '教室',
    registration_opens_at: new Date(now - 60000).toISOString(),
    registration_closes_at: new Date(now + 60000).toISOString(),
    starts_at: new Date(now + 120000).toISOString(), ends_at: new Date(now + 180000).toISOString(),
    is_published: true, manager_id: null });
});

const post = (path, body, token) => fetch(`${base}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body)
});
const get = (path, token) => fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
const lastLinkToken = () => new URL(sentMails.at(-1).text.match(/https?:\/\/\S+/)[0]).hash.split('token=')[1];
const loginToken = async (email = student.email, password = student.password) =>
  (await (await post('/auth/login', { email, password })).json()).token;

test('密碼以 scrypt 加鹽雜湊保存，可驗證且每次雜湊不同', async () => {
  const a = await hashPassword('secret-password');
  const b = await hashPassword('secret-password');
  assert.notEqual(a, b);
  assert.ok(!a.includes('secret-password'));
  assert.equal(await verifyPassword('secret-password', a), true);
  assert.equal(await verifyPassword('wrong-password', a), false);
});

test('註冊：校園 Email 建立一般使用者並提示到主控台查看驗證連結', async () => {
  const res = await post('/auth/register', { ...student, role: 'admin' });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.verification_email.status, 'console');
  assert.match(body.message, /請到後端主控台查看驗證連結/);
  assert.doesNotMatch(body.message, /已寄/);
  assert.equal(body.data.role, 'user', '不可透過註冊取得管理權限');
  assert.equal(body.data.email, 'ming@mail.ntou.edu.tw', 'Email 去空白並轉小寫');
  assert.equal(body.data.email_verified, false);
  assert.ok(!('password_hash' in body.data));
  assert.equal(sentMails.length, 1);
  assert.equal(sentMails[0].to, 'ming@mail.ntou.edu.tw');
  assert.match(sentMails[0].text, /http:\/\/127\.0\.0\.1:8000\/verify-email\.html#token=[A-Za-z0-9_-]{43}/);
  const stored = mockUsers.find(user => user.email === 'ming@mail.ntou.edu.tw');
  assert.ok(stored.password_hash.startsWith('scrypt$'));
  assert.ok(!mockVerificationTokens[0].token_hash.includes(lastLinkToken()), '只保存驗證碼摘要');
});

test('註冊：拒絕非校園網域、重複 Email（不分大小寫）、密碼過短與不合法身分', async () => {
  assert.equal((await post('/auth/register', { ...student, email: 'ming@gmail.com' })).status, 400);
  assert.equal((await post('/auth/register', { ...student, email: 'ming@evil-ntou.edu.tw' })).status, 400);
  assert.equal((await post('/auth/register', { ...student, password: 'short' })).status, 400);
  assert.equal((await post('/auth/register', { ...student, campus_identity: 'admin' })).status, 400);
  assert.equal((await post('/auth/register', { ...student, name: '  ' })).status, 400);
  assert.equal((await post('/auth/register', student)).status, 201);
  const dup = await post('/auth/register', { ...student, email: '  MING@mail.ntou.edu.tw ' });
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).error, '該 Email 已經被註冊');
  assert.equal(mockUsers.length, 1);
});

test('註冊：未設定允許網域時暫停註冊（503）', async () => {
  const saved = process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS;
  delete process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS;
  try {
    assert.equal((await post('/auth/register', student)).status, 503);
  } finally {
    process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS = saved;
  }
});

test('登入：密碼錯誤與帳號不存在回傳相同訊息；正確時取得 Token 與個人資料', async () => {
  await post('/auth/register', student);
  const wrong = await post('/auth/login', { email: student.email, password: 'wrong password!' });
  const missing = await post('/auth/login', { email: 'nobody@mail.ntou.edu.tw', password: 'whatever123' });
  assert.equal(wrong.status, 401);
  assert.equal(missing.status, 401);
  assert.equal((await wrong.json()).error, (await missing.json()).error);
  assert.equal((await post('/auth/login', { email: student.email })).status, 400);

  const ok = await post('/auth/login', { email: ' MING@mail.ntou.edu.tw', password: student.password });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.token);
  assert.equal(body.user.email_verified, false);

  const me = await get('/users/me', body.token);
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.name, '王小明');
  assert.ok(!('password_hash' in meBody));
  assert.equal((await get('/users/me')).status, 401);
});

test('登入切換：同一測試密鑰簽發的原型 Token 回傳 401，正式登入後可查詢帳號', async () => {
  const registration = await post('/auth/register', student);
  const { data: user } = await registration.json();
  const prototypeToken = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
  assert.equal((await get('/users/me', prototypeToken)).status, 401);

  const session = await loginToken();
  const currentUser = await get('/users/me', session);
  assert.equal(currentUser.status, 200);
  assert.equal((await currentUser.json()).id, user.id);
});

test('US-02／US-03：未驗證不可報名；驗證後同一 Token 可報名，重複報名 409', async () => {
  await post('/auth/register', student);
  const token = await loginToken();
  const before = await post('/events/301/register', {}, token);
  assert.equal(before.status, 403);
  assert.match((await before.json()).error, /Email 驗證/);
  assert.equal(mockRegistrations.length, 0, '未驗證不得新增報名紀錄');

  const verified = await post('/auth/verify-email', { token: lastLinkToken() });
  assert.equal(verified.status, 200);
  assert.equal((await (await get('/users/me', token)).json()).email_verified, true);

  mockEvents[0].is_published = false;
  assert.equal((await post('/events/301/register', {}, token)).status, 404);
  assert.equal(mockRegistrations.length, 0);
  mockEvents[0].is_published = true;

  const registered = await post('/events/301/register', {}, token);
  assert.equal(registered.status, 201);
  const { data: registration } = await registered.json();
  assert.equal((await post('/events/301/register', {}, token)).status, 409);

  mockEvents[0].starts_at = new Date(Date.now() - 1).toISOString();
  const cancellation = await fetch(`${base}/users/me/registrations/${registration.id}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(cancellation.status, 409);
  assert.equal(mockRegistrations[0].status, 'registered');
});

test('驗證連結：無效 400、已使用 409、過期 410', async () => {
  await post('/auth/register', student);
  const linkToken = lastLinkToken();
  assert.equal((await post('/auth/verify-email', { token: 'not-a-token' })).status, 400);
  assert.equal((await post('/auth/verify-email', { token: 'A'.repeat(43) })).status, 400);
  assert.equal((await post('/auth/verify-email', { token: linkToken })).status, 200);
  assert.equal((await post('/auth/verify-email', { token: linkToken })).status, 409);

  await post('/auth/register', { ...student, email: 'hua@mail.ntou.edu.tw' });
  mockVerificationTokens.at(-1).expires_at = Date.now() - 1;
  assert.equal((await post('/auth/verify-email', { token: lastLinkToken() })).status, 410);
});

test('PostgreSQL 驗證先鎖帳號，再重新檢查驗證碼是否已被重寄作廢', async () => {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('FOR UPDATE OF u')) return { rows: [{ id: 7 }] };
      if (sql.includes('AS expired')) return { rows: [{ id: 1, used_at: null, expired: true }] };
    },
    release() { calls.push({ sql: 'RELEASE' }); }
  };

  await assert.rejects(verifyEmail('A'.repeat(43), { connect: async () => client }), { statusCode: 410 });
  assert.deepEqual(calls.map(({ sql }) => sql.split(/\s/)[0]), ['BEGIN', 'SELECT', 'SELECT', 'ROLLBACK', 'RELEASE']);
  assert.match(calls[1].sql, /FOR UPDATE OF u/);
  assert.match(calls[2].sql, /AS expired[\s\S]*FOR UPDATE$/);
  assert.equal(calls[2].params[1], 7);
});

test('重寄驗證信：60 秒冷卻、舊連結作廢、帳號不存在也回傳相同訊息', async () => {
  await post('/auth/register', student);
  const oldToken = lastLinkToken();

  const tooSoon = await post('/auth/resend-verification', { email: student.email });
  assert.equal(tooSoon.status, 429);
  assert.ok(Number(tooSoon.headers.get('retry-after')) > 0);

  mockVerificationTokens.forEach(item => { item.created_at -= 61 * 1000; });
  const resent = await post('/auth/resend-verification', { email: student.email });
  assert.equal(resent.status, 202);
  const resentBody = await resent.json();
  assert.match(resentBody.message, /請到後端主控台查看驗證連結/);
  assert.doesNotMatch(resentBody.message, /已寄/);
  assert.equal(sentMails.length, 2);
  assert.equal((await post('/auth/verify-email', { token: oldToken })).status, 410, '舊連結作廢');
  assert.equal((await post('/auth/verify-email', { token: lastLinkToken() })).status, 200);

  const unknown = await post('/auth/resend-verification', { email: 'nobody@mail.ntou.edu.tw' });
  assert.equal(unknown.status, 202);
  assert.deepEqual(await unknown.json(), resentBody);
  const alreadyVerified = await post('/auth/resend-verification', { email: student.email });
  assert.equal(alreadyVerified.status, 202);
  assert.deepEqual(await alreadyVerified.json(), resentBody);
  assert.equal(sentMails.length, 2, '不存在或已驗證的帳號不寄信');
});

test('個人資料：可更新姓名與身分，不可變更角色或 Email', async () => {
  await post('/auth/register', student);
  const token = await loginToken();
  const patch = (body) => fetch(`${base}/users/me`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  const ok = await patch({ name: '王大明', campus_identity: 'teacher' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.data.name, '王大明');
  assert.equal(body.data.campus_identity, 'teacher');
  assert.equal((await patch({ role: 'admin' })).status, 400);
  assert.equal((await patch({ email: 'x@mail.ntou.edu.tw' })).status, 400);
  assert.equal(mockUsers[0].role, 'user');
});
