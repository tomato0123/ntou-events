const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const root = path.join(__dirname, '../..');
const pg = require('pg');
const { Pool } = pg;
const applicationPools = [];
// Track real application pools so cleanup closes connections before dropping only our test database.
pg.Pool = class extends Pool {
  constructor(...args) { super(...args); applicationPools.push(this); }
};
const report = { version: 'current checkout',
  environment: 'Real PostgreSQL + actual Express HTTP + actual local SMTP protocol; NO external mailbox delivery',
  checks: [] };
let failMail = false;
const accepted = [];
const sockets = new Set();
const smtp = net.createServer(socket => {
  sockets.add(socket); socket.on('close', () => sockets.delete(socket));
  socket.write('220 localhost US09 acceptance SMTP\r\n');
  let buffer = '', inData = false, content = [], recipients = [];
  socket.on('data', chunk => {
    buffer += chunk.toString();
    while (buffer.includes('\r\n')) {
      const i = buffer.indexOf('\r\n'); const line = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      if (inData) {
        if (line === '.') { accepted.push({ recipients: [...recipients], content: content.join('\r\n') });
          inData = false; content = []; socket.write('250 2.0.0 accepted locally\r\n'); }
        else content.push(line);
      } else if (/^(EHLO|HELO)/i.test(line)) socket.write('250 localhost\r\n');
      else if (/^MAIL FROM:/i.test(line)) { recipients = []; socket.write('250 OK\r\n'); }
      else if (/^RCPT TO:/i.test(line)) { recipients.push(line.match(/<([^>]+)>/)?.[1]); socket.write('250 OK\r\n'); }
      else if (/^DATA$/i.test(line)) {
        if (failMail) socket.write('451 4.3.0 intentional acceptance-test failure\r\n');
        else { inData = true; socket.write('354 End with dot\r\n'); }
      } else if (/^QUIT$/i.test(line)) socket.end('221 Bye\r\n');
      else socket.write('250 OK\r\n');
    }
  });
});
// Explicit opt-in. Only this runner's disposable database on loopback is created and dropped.
if (process.env.US09_DISPOSABLE_PG !== '1' || process.env.DATABASE_URL ||
    !['127.0.0.1', 'localhost', '::1'].includes(process.env.PGHOST || 'localhost')) {
  console.error('Set US09_DISPOSABLE_PG=1 and loopback PGHOST/PGPORT/PGUSER. DATABASE_URL must be unset.');
  process.exit(1);
}
const dbName = 'us09_acceptance_' + randomBytes(8).toString('hex');
const dbOptions = { host: process.env.PGHOST || '127.0.0.1', port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres', password: process.env.PGPASSWORD, connectionTimeoutMillis: 5000 };
const admin = new Pool({ ...dbOptions, database: 'postgres' });
const pool = new Pool({ ...dbOptions, database: dbName });
let databaseCreated = false;
let http, stopWorker;
function check(name, details) { report.checks.push({ name, result: 'Pass', details }); console.log('PASS', name); }
async function main() {
  await admin.query('CREATE DATABASE ' + dbName);
  databaseCreated = true;
  await pool.query(fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8'));
  smtp.listen(0, '127.0.0.1'); await once(smtp, 'listening');
  Object.assign(process.env, { PGHOST: dbOptions.host, PGPORT: String(dbOptions.port), PGDATABASE: dbName, PGUSER: dbOptions.user,
    JWT_SECRET: randomBytes(32).toString('hex'), MAIL_TRANSPORT: 'smtp', SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtp.address().port), SMTP_SECURE: 'false', MAIL_FROM: 'US09 test <sender@example.test>',
    PUBLIC_APP_URL: 'http://127.0.0.1' });
  for (const key of ['DATABASE_URL', 'RENDER', 'USE_MOCK_DB', 'SMTP_USER', 'SMTP_PASS']) delete process.env[key];
  const app = require(path.join(root, 'server/index'));
  const notifications = require(path.join(root, 'server/notification-service'));
  const { generateToken } = require(path.join(root, 'server/auth-middleware'));
  http = app.listen(0, '127.0.0.1'); await once(http, 'listening');
  const base = `http://127.0.0.1:${http.address().port}/api`;
  const users = [];
  for (const [name, role] of [['owner','event_manager'], ['other','event_manager'], ['registered','user'],
    ['waitlisted','user'], ['cancelled','user'], ['outsider','user']]) {
    const { rows } = await pool.query('INSERT INTO users(name,email,role,email_verified_at) VALUES($1,$2,$3,NOW()) RETURNING *',
      [name, name + '@example.test', role]);
    users.push({ ...rows[0], token: generateToken(rows[0]) });
  }
  const [owner, other, member, waiting, cancelled, outsider] = users;
  async function request(method, url, user, body) {
    const res = await fetch(base + url, { method, headers: { ...(user ? { Authorization: 'Bearer ' + user.token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
  }
  let event = { title: 'US09 isolated acceptance', description: 'Dedicated local test only', location: 'Room A',
    category: 'lecture', starts_at: '2031-01-03T02:00:00Z', ends_at: '2031-01-03T04:00:00Z',
    registration_opens_at: '2026-01-01T00:00:00Z', registration_closes_at: '2031-01-02T00:00:00Z',
    is_published: true, capacity: 1 };
  const created = await request('POST', '/events', owner, event); assert.equal(created.status, 201, JSON.stringify(created));
  const id = created.body.data.id;
  for (const [user, status] of [[member,'registered'],[waiting,'waitlisted'],[cancelled,'cancelled']])
    await pool.query('INSERT INTO registrations(user_id,event_id,status) VALUES($1,$2,$3)', [user.id,id,status]);
  async function put(changes, user = owner) { const data = { ...event, ...changes };
    const result = await request('PUT', `/events/${id}`, user, data); if (result.status === 200) event = data; return result; }
  let result = await put({ description: 'description only' }); assert.equal(result.status,200); assert.equal(result.body.data.notified_count,0);
  assert.equal(accepted.length,0); check('非核心欄位修改不通知');
  result = await put({ title: 'US09 changed title', location: 'Room B', starts_at:'2031-01-03T03:00:00Z', ends_at:'2031-01-03T05:00:00Z' });
  assert.equal(result.status,200); assert.equal(result.body.data.notified_count,2); assert.equal(result.body.data.email.sent,2);
  assert.equal(accepted.length,2); assert.deepEqual(accepted.flatMap(m=>m.recipients).sort(),['registered@example.test','waitlisted@example.test']);
  const n = (await pool.query('SELECT * FROM notifications ORDER BY id')).rows;
  assert.equal(n.length,2); assert.match(n[0].message,/活動名稱/); assert.match(n[0].message,/2031\/01\/03 11:00/);
  check('實際 PostgreSQL 通知與 outbox、HTTP 更新及本機 SMTP 收件對象', '正式、候補各一則，取消與未報名者零則；此為本機 SMTP 接收，非校園信箱送達');
  result = await put({ starts_at:'2031-01-03T11:00:00+08:00', ends_at:'2031-01-03T13:00:00+08:00' });
  assert.equal(result.body.data.notified_count,0); assert.equal(accepted.length,2); check('同一時間改時區寫法不重複通知');
  const endpoint = `/manage/events/${id}/notification-emails`;
  for (const [user, status] of [[null,401],[other,403],[outsider,403]]) {
    assert.equal((await request('GET',endpoint,user)).status,status);
    assert.equal((await request('POST',endpoint+'/retry',user)).status,status);
  }
  assert.equal((await put({ location:'forbidden' },other)).status,403);
  const mine = await request('GET','/users/me/notifications',member); assert.equal(mine.body.data.length,1);
  assert.equal((await request('GET','/users/me/notifications',cancelled)).body.data.length,0);
  assert.equal((await request('GET','/users/me/notifications',outsider)).body.data.length,0);
  const noticeId = mine.body.data[0].id;
  assert.equal((await request('GET','/users/me/notifications',null)).status,401);
  assert.equal((await request('PATCH',`/users/me/notifications/${noticeId}/read`,waiting)).status,404);
  assert.equal((await request('PATCH',`/users/me/notifications/${noticeId}/read`,member)).status,200);
  assert.equal((await request('GET','/users/me/notifications',member)).body.unread_count,0);
  check('真實 HTTP 與資料庫：活動歸屬、訪客、狀態查詢、重試與通知已讀權限');
  let status = await request('GET',endpoint,owner); assert.equal(status.cache,'no-store'); assert.ok(!JSON.stringify(status.body).includes('@example.test'));
  check('寄送狀態不洩漏收件 Email 且禁止快取');
  await pool.query("UPDATE users SET role='user' WHERE id=$1",[owner.id]);
  assert.equal((await request('GET',endpoint,owner)).status,403); assert.equal((await put({location:'revoked'},owner)).status,403);
  await pool.query("UPDATE users SET role='event_manager' WHERE id=$1",[owner.id]); check('撤權後舊 JWT 立即失效');
  const beforeRollback = (await pool.query('SELECT title FROM events WHERE id=$1',[id])).rows[0].title;
  const countBefore = (await pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n;
  await pool.query("CREATE FUNCTION reject_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'US09 intentional insert failure'; END $$; CREATE TRIGGER reject_notice BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION reject_notice()");
  try { result=await put({title:'must rollback'}); assert.equal(result.status,500);
    assert.equal((await pool.query('SELECT title FROM events WHERE id=$1',[id])).rows[0].title,beforeRollback);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n,countBefore); assert.equal(accepted.length,2);
  } finally { await pool.query('DROP TRIGGER reject_notice ON notifications; DROP FUNCTION reject_notice()'); }
  check('真實資料庫寫入失敗：活動、通知與 outbox 全部回滾，沒有寄信');
  failMail=true; result=await put({location:'SMTP temporarily unavailable'});
  assert.equal(result.status,200); assert.equal(result.body.data.email.retrying,2); assert.equal(result.body.data.email.sent,0);
  assert.equal((await pool.query('SELECT location FROM events WHERE id=$1',[id])).rows[0].location,'SMTP temporarily unavailable');
  check('真實 SMTP 451 失敗：核心更新保留、站內通知保存、Email 等待重試');
  const waits=[1,5,15,60];
  for(let attempt=1;attempt<=5;attempt++) {
    const rows=(await pool.query("SELECT *,EXTRACT(EPOCH FROM(next_attempt_at-NOW())) AS wait_seconds FROM notification_emails WHERE status IN ('pending','failed') ORDER BY id")).rows;
    assert.equal(rows.length,2); assert.ok(rows.every(r=>r.attempts===attempt));
    if(attempt<5) assert.ok(rows.every(r=>Math.abs(Number(r.wait_seconds)-waits[attempt-1]*60)<5));
    else assert.ok(rows.every(r=>r.status==='failed'&&/451/.test(r.last_error)));
    if(attempt<5) { await pool.query("UPDATE notification_emails SET next_attempt_at=NOW()-interval '1 second' WHERE status='pending'"); await notifications.deliverPendingEmails(pool,{eventId:id}); }
  }
  check('真實 outbox 重試 1、5、15、60 分鐘與第 5 次 failed', '驗證實際 next_attempt_at；為避免等待 81 分鐘，測試庫將到期時間提前後執行下一輪');
  failMail=false; result=await request('POST',endpoint+'/retry',owner); assert.equal(result.status,200);
  assert.equal(result.body.data.requeued,2); assert.equal(result.body.data.status.failed,0); assert.equal(result.body.data.status.sent,4);
  assert.equal(accepted.length,4); check('寄信恢復後由實際 HTTP 手動重試成功並保存 sent');
  failMail=true; await put({location:'automatic retry test'}); failMail=false;
  await pool.query("UPDATE notification_emails SET next_attempt_at=NOW()-interval '1 second' WHERE status='pending'");
  stopWorker=notifications.startEmailRetryWorker({intervalMs:50,customPool:pool});
  for(let i=0;i<40;i++){ if((await pool.query("SELECT count(*)::int AS n FROM notification_emails WHERE status='pending'")).rows[0].n===0)break;await new Promise(r=>setTimeout(r,50)); }
  stopWorker(); stopWorker=null; assert.equal((await pool.query("SELECT count(*)::int AS n FROM notification_emails WHERE status='pending'")).rows[0].n,0);
  assert.equal(accepted.length,6); check('實際背景 worker 自動取件重試成功', '驗收加速輪詢為 50ms，正式預設 60 秒；未變更產品程式');
  failMail=true; await put({location:'parallel workers'}); failMail=false;
  await pool.query("UPDATE notification_emails SET next_attempt_at=NOW()-interval '1 second' WHERE status='pending'");
  await Promise.all([notifications.deliverPendingEmails(pool,{eventId:id}),notifications.deliverPendingEmails(pool,{eventId:id})]);
  assert.equal(accepted.length,8); check('實際 PostgreSQL 同時取件不重複寄送（SKIP LOCKED）');
  result=await put({is_published:false}); assert.equal(result.body.data.notification_type,'event_unpublished');assert.equal(result.body.data.notified_count,2);
  assert.deepEqual((await pool.query('SELECT status FROM registrations ORDER BY id')).rows.map(r=>r.status),['registered','waitlisted','cancelled']);
  check('下架通知不更改報名與候補狀態');
  report.result='Pass within isolated PostgreSQL + local SMTP scope; external mailbox and deployed browser acceptance pending';
}
main().catch(error=>{report.result='Fail';report.error=error.stack;console.error(error);process.exitCode=1;}).finally(async()=>{
  stopWorker?.();if(http)await new Promise(r=>http.close(r));for(const s of sockets)s.destroy();if(smtp.listening)await new Promise(r=>smtp.close(r));
  await pool.end();
  await Promise.all(applicationPools.map(p => p.end()));
  if (databaseCreated) {
    await admin.query('DROP DATABASE ' + dbName);
  }
  await admin.end();
  console.log(JSON.stringify({ result: report.result, checks: report.checks.length, error: report.error || null }));
  process.exit(process.exitCode||0);
});


