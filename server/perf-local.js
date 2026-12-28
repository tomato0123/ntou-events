// Run from repo root: node server/perf-local.js (set PG_BIN to PostgreSQL bin directory).
// Temporary local cluster only. Never use the application's database or send mail.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Client } = require('pg');

async function run() {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ntou-perf-'));
  const data = path.join(root, 'data');
  const password = randomBytes(24).toString('hex');
  const pw = path.join(root, 'pw');
  const pg = (name, ...args) => execFileSync(path.join(process.env.PG_BIN || '', name),
    ['-D', data, ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  let started = false, db, server;
  const report = { node: process.version, platform: process.platform, host: 'loopback',
    maxConnections:100, users:20, events:1000, background:10000, requests:[], passed:false };
  try {
    fs.writeFileSync(pw, password, { mode: 0o600 });
    pg('initdb', '-U', 'perf', '--pwfile=' + pw, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C');
    pg('pg_ctl', '-l', path.join(root, 'pg.log'), '-o', '-h 127.0.0.1 -p 55483 -N 100', '-w', 'start');
    started = true;
    Object.assign(process.env, {
      DATABASE_URL: 'postgresql://perf:' + password + '@127.0.0.1:55483/postgres',
      JWT_SECRET: randomBytes(32).toString('hex'), MAIL_TRANSPORT: 'console',
      ALLOWED_CAMPUS_EMAIL_DOMAINS: 'example.invalid'
    });
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    report.postgres = (await db.query('SHOW server_version')).rows[0].server_version;
    await db.query(fs.readFileSync(path.join(__dirname, '../database/schema.sql'), 'utf8'));
    const hash = await require('./auth-service').hashPassword(password);
    await db.query(`INSERT INTO users(name,email,password_hash,email_verified_at,campus_identity)
      SELECT 'Test'||i, i||'@example.invalid', $1, now(), 'student' FROM generate_series(1,520) i`, [hash]);
    await db.query(`INSERT INTO events(title,description,location,category,starts_at,ends_at,
      registration_opens_at,registration_closes_at,is_published)
      SELECT '講座'||i,'Test','Room',(ARRAY['lecture','club','sports','other'])[1+i%4],
      now()+interval '2 days',now()+interval '3 days',now()-interval '1 day',now()+interval '1 day',true
      FROM generate_series(1,1000) i;
      INSERT INTO registrations(user_id,event_id)
      SELECT i,101+((i*20+j)%900) FROM generate_series(1,500) i, generate_series(0,19) j`);
    server = require('./index').listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/';
    const samples = { search: [], register: [], cancel: [] };
    async function call(route, method, token, expected, metric, body) {
      const start = performance.now();
      const res = await fetch(base + route, { method, body, signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } });
      const raw = await res.text();
      if (metric) {
        const ms = performance.now() - start;
        samples[metric].push(ms);
        report.requests.push([metric, route, res.status, Number(ms.toFixed(3))]);
      }
      if (expected === null) return res.status;
      assert.equal(res.status, expected, route + ' ' + raw.slice(0,120));
      return JSON.parse(raw);
    }
    const tokens = await Promise.all(Array.from({ length: 20 }, async (_, i) =>
      (await call('auth/login', 'POST', '', 200, null,
        JSON.stringify({ email: (501+i)+'@example.invalid', password }))).token));
    await Promise.all(tokens.map(async (token, i) => {
      for (let j = 0; j < 5; j++) {
        const result = await call('events?search=講座', 'GET', token, 200, 'search');
        assert.equal(result.data.length, 1000);
        const reg = await call('events/'+(1+i+j*20)+'/register', 'POST', token, 201, 'register');
        assert.equal(reg.data.status, 'registered');
        await call('users/me/registrations/'+reg.data.id, 'DELETE', token, 200, 'cancel');
      }
    }));
    let slow = 0;
    for (const [key, times] of Object.entries(samples)) {
      times.sort((a,b) => a-b);
      assert.equal(times.length, 100);
      const over = times.filter(t => t > (key === 'search' ? 7000 : 5000)).length;
      slow += over;
      console.log(key, { count: times.length, p95: times[94], max: times[99], over });
    }
    const counts = async sql => (await db.query(sql)).rows[0];
    assert.deepEqual(await counts(`SELECT count(*) FILTER(WHERE user_id<=500 AND status='registered')::int AS bg,
      count(*) FILTER(WHERE user_id>500 AND status='cancelled')::int AS cancelled,
      count(*) FILTER(WHERE user_id>500 AND status!='cancelled')::int AS active,
      count(distinct (user_id,event_id)) FILTER(WHERE status!='cancelled')::int AS pairs FROM registrations`),
      { bg:10000, cancelled:100, active:0, pairs:10000 });
    console.log('Database checks passed');
    report.database = { registered:10000, distinctActivePairs:10000, cancelled:100, residual:0 };
    await db.query('UPDATE events SET capacity=1 WHERE id=1');
    const race = await Promise.all(tokens.map(t => call('events/1/register','POST',t,201)));
    const positions = race.filter(r => r.data.status === 'waitlisted').map(r => r.data.waitlist_position);
    assert.deepEqual(positions.sort((a,b)=>a-b), Array.from({length:19},(_,i)=>i+1));
    const duplicate = await Promise.all(tokens.map(() => call('events/2/register','POST',tokens[0],null)));
    assert.equal(duplicate.filter(s=>s===201).length,1);
    assert.equal(duplicate.filter(s=>s===409).length,19);
    for (const id of [1,2]) {
      assert.deepEqual(await counts(`SELECT count(*) FILTER(WHERE status='registered')::int AS registered,
        count(*) FILTER(WHERE status='waitlisted')::int AS waiting FROM registrations WHERE event_id=${id}`),
        { registered:1, waiting:id===1?19:0 });
    }
    console.log('Capacity and duplicate checks passed');
    const winner = race.findIndex(r => r.data.status === 'registered');
    const cancel = 'users/me/registrations/' + race[winner].data.id;
    const codes = await Promise.all(tokens.map(() => call(cancel,'DELETE',tokens[winner],null)));
    assert.equal(codes.filter(s=>s===200).length,1);
    assert.equal(codes.filter(s=>s===404).length,19);
    const first = race.find(r=>r.data.waitlist_position===1).data.id;
    assert.deepEqual(await counts(`SELECT count(*) FILTER(WHERE status='registered')::int AS registered,
      count(*) FILTER(WHERE status='waitlisted')::int AS waiting,
      max(id) FILTER(WHERE status='registered') AS promoted FROM registrations WHERE event_id=1`),
      {registered:1, waiting:18, promoted:first});
    report.concurrency = {registered:1, waiting:19, duplicatesRejected:19,
      cancellations:1, repeatedCancellationsRejected:19, firstPromoted:true, remaining:18};
    console.log('Concurrent cancellation passed');
    assert.equal(slow, 0);
    report.passed = true;
  } finally {
    if (server) {
      await new Promise(resolve => server.close(resolve));
      // Let application pools expire idle connections before shutting down PostgreSQL.
      await new Promise(resolve => setTimeout(resolve, 11000));
    }
    await db?.end();
    if (started) pg('pg_ctl', '-m', 'fast', '-w', 'stop');
    fs.rmSync(root, { recursive:true, force:true });
    if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
