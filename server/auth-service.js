// US-02 校園帳號服務：註冊、登入、Email 驗證、重寄驗證信、個人資料
// 對應 SRD US-02、BFR-01、NFR-03、NFR-06；API 規格 1.1–1.4。
// 介面與資料表名稱沿用小組 loginAndRegist 分支的契約（email_verified_at、email_verification_tokens 等）。
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { Pool } = require('pg');
const { generateToken } = require('./auth-middleware');
const { mockUsers } = require('./registration-service');
const { createMailer, getMailTransport } = require('./mail-adapter');

const pool = new Pool({ connectionTimeoutMillis: 5000 });
const scrypt = promisify(crypto.scrypt);

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const CAMPUS_IDENTITIES = new Set(['student', 'teacher', 'staff']);
const RESEND_COOLDOWN_SECONDS = 60;
const RESEND_PER_HOUR = 5;
const GENERIC_RESEND_MESSAGE = '若此 Email 已註冊且尚未驗證，請查看信箱並使用最新一封信中的連結。';
const CONSOLE_RESEND_MESSAGE = '開發模式。若此 Email 已註冊且尚未驗證，請到後端主控台查看驗證連結。';

// 記憶體驗證碼（USE_MOCK_DB=true 時使用）
const mockVerificationTokens = [];

function httpError(statusCode, message, extra = {}) {
  return Object.assign(new Error(message), { statusCode }, extra);
}

function isMock(database) {
  return database.isMock === true ||
    (database === pool && process.env.USE_MOCK_DB === 'true');
}

function config(env = process.env) {
  const port = env.PORT || 8000;
  return {
    allowedDomains: String(env.ALLOWED_CAMPUS_EMAIL_DOMAINS || '')
      .split(',').map(item => item.trim().toLowerCase()).filter(Boolean),
    ttlMinutes: Math.max(1, Number(env.EMAIL_VERIFICATION_TTL_MINUTES) || 1440),
    publicAppUrl: String(env.PUBLIC_APP_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '')
  };
}

/* ---------- 輸入驗證 ---------- */
function normalizeEmail(value) {
  if (typeof value !== 'string') throw httpError(400, '請輸入電子信箱');
  const email = value.trim().toLowerCase();
  if (!email) throw httpError(400, '請輸入電子信箱');
  if (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw httpError(400, '電子信箱格式不正確');
  }
  return email;
}

function isAllowedCampusEmail(email, allowedDomains) {
  const domain = email.split('@')[1];
  return allowedDomains.some(allowed => domain === allowed || domain.endsWith(`.${allowed}`));
}

function validatePassword(value) {
  // 密碼不去除前後空白，長度 8–128 字元
  if (typeof value !== 'string' || value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) {
    throw httpError(400, `密碼長度須為 ${PASSWORD_MIN}–${PASSWORD_MAX} 字元`);
  }
  return value;
}

function validateName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw httpError(400, '請輸入姓名');
  if (name.length > 100) throw httpError(400, '姓名不可超過 100 字元');
  return name;
}

function validateIdentity(value) {
  if (!CAMPUS_IDENTITIES.has(value)) {
    throw httpError(400, '校園身分不合法，僅限 student, teacher, staff');
  }
  return value;
}

function validateGender(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 20) {
    throw httpError(400, '性別不可超過 20 字元');
  }
  return value.trim() || null;
}

/* ---------- 密碼雜湊（scrypt，NFR-03） ---------- */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltText, keyText] = parts;
  const expected = Buffer.from(keyText, 'base64');
  const actual = await scrypt(password, Buffer.from(saltText, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// 帳號不存在時也做一次雜湊，避免以回應時間探測帳號
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

/* ---------- 驗證碼 ---------- */
function newVerificationToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') };
}

function tokenHash(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw httpError(400, '驗證連結無效');
  }
  return crypto.createHash('sha256').update(token).digest('hex');
}

function verificationLink(token, env) {
  return `${config(env).publicAppUrl}/verify-email.html#token=${token}`;
}

async function sendVerificationMail(user, token, send = createMailer()) {
  const link = verificationLink(token);
  return send({
    to: user.email,
    subject: '海大活動報名系統｜請驗證您的校園 Email',
    text: `${user.name || ''} 您好：\n\n請開啟以下連結完成校園 Email 驗證（${config().ttlMinutes / 60} 小時內有效）：\n${link}\n\n若您沒有註冊海大活動報名系統，請忽略此信。`
  });
}

/* ---------- 公開的使用者資料（不含 password_hash） ---------- */
function publicUser(row) {
  const verifiedAt = row.email_verified_at ? new Date(row.email_verified_at).toISOString() : null;
  return {
    id: row.id,
    name: row.name ?? null,
    email: row.email,
    role: row.role,
    campus_identity: row.campus_identity ?? null,
    gender: row.gender ?? null,
    email_verified: Boolean(verifiedAt),
    email_verified_at: verifiedAt
  };
}

const USER_COLUMNS = 'id, name, email, role, campus_identity, gender, email_verified_at';

/* ---------- 1.1 註冊 ---------- */
async function register(input = {}, database = pool, send = undefined) {
  const { allowedDomains, ttlMinutes } = config();
  const name = validateName(input.name);
  const email = normalizeEmail(input.email);
  const password = validatePassword(input.password);
  const campusIdentity = validateIdentity(input.campus_identity);
  const gender = validateGender(input.gender);
  if (!allowedDomains.length) {
    throw httpError(503, '系統尚未設定允許註冊的校園 Email 網域，請聯絡管理員');
  }
  if (!isAllowedCampusEmail(email, allowedDomains)) {
    throw httpError(400, `請使用校園 Email 註冊（允許的網域：${allowedDomains.join('、')}）`);
  }

  const passwordHash = await hashPassword(password);
  const { token, hash } = newVerificationToken();
  let user;

  if (isMock(database)) {
    if (mockUsers.some(item => String(item.email || '').trim().toLowerCase() === email)) {
      throw httpError(409, '該 Email 已經被註冊');
    }
    user = {
      id: mockUsers.reduce((max, item) => Math.max(max, item.id), 0) + 1,
      name, email, role: 'user', campus_identity: campusIdentity, gender,
      password_hash: passwordHash, email_verified_at: null
    };
    mockUsers.push(user);
    mockVerificationTokens.push({
      user_id: user.id, token_hash: hash, used_at: null,
      created_at: Date.now(), expires_at: Date.now() + ttlMinutes * 60000
    });
  } else {
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      user = (await client.query(
        `INSERT INTO users (name, email, password_hash, role, campus_identity, gender)
         VALUES ($1, $2, $3, 'user', $4, $5)
         RETURNING ${USER_COLUMNS}`,
        [name, email, passwordHash, campusIdentity, gender]
      )).rows[0];
      await client.query(
        `INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, clock_timestamp() + make_interval(mins => $3))`,
        [user.id, hash, ttlMinutes]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') throw httpError(409, '該 Email 已經被註冊');
      throw error;
    } finally {
      client.release();
    }
  }

  // 帳號已保存後才寄信；寄送失敗不刪除帳號，使用者可之後重寄
  let status;
  try {
    const delivery = await sendVerificationMail(user, token, send);
    status = delivery === 'console' ? 'console' : 'sent';
  } catch (error) {
    status = 'failed';
    console.error('寄送驗證信失敗：', error.message);
  }
  return { user: publicUser(user), verification_email: { status } };
}

/* ---------- 1.2 登入 ---------- */
async function login(input = {}, database = pool) {
  if (!input.email || !input.password) throw httpError(400, '請輸入電子信箱與密碼');
  let email;
  try { email = normalizeEmail(input.email); } catch { throw httpError(401, '帳號或密碼錯誤'); }
  const password = typeof input.password === 'string' ? input.password : '';

  const user = isMock(database)
    ? mockUsers.find(item => String(item.email || '').trim().toLowerCase() === email)
    : (await database.query(
      `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE lower(trim(email)) = $1`,
      [email]
    )).rows[0];

  const valid = user?.password_hash
    ? await verifyPassword(password, user.password_hash)
    : (await verifyPassword(password, await DUMMY_HASH), false);
  if (!valid) throw httpError(401, '帳號或密碼錯誤');

  const publicData = publicUser(user);
  return {
    token: generateToken({ id: user.id, name: user.name, email: user.email, role: user.role }),
    user: publicData
  };
}

/* ---------- Email 驗證 ---------- */
async function verifyEmail(token, database = pool) {
  const hash = tokenHash(token);

  if (isMock(database)) {
    const record = mockVerificationTokens.find(item => item.token_hash === hash);
    if (!record) throw httpError(400, '驗證連結無效');
    if (record.used_at) throw httpError(409, '此驗證連結已使用過，請直接登入');
    if (record.expires_at <= Date.now()) throw httpError(410, '驗證連結已過期，請重新寄送驗證信');
    record.used_at = Date.now();
    const user = mockUsers.find(item => item.id === record.user_id);
    if (user && !user.email_verified_at) user.email_verified_at = new Date().toISOString();
    return { message: 'Email 驗證成功，現在可以報名活動了' };
  }

  const client = await database.connect();
  try {
    await client.query('BEGIN');
    // 與重寄一樣先鎖帳號，取得鎖後再重新讀取驗證碼狀態。
    const user = (await client.query(
      `SELECT u.id FROM users u
       JOIN email_verification_tokens t ON t.user_id = u.id
       WHERE t.token_hash = $1 FOR UPDATE OF u`,
      [hash]
    )).rows[0];
    if (!user) throw httpError(400, '驗證連結無效');
    const record = (await client.query(
      `SELECT id, used_at, expires_at <= clock_timestamp() AS expired
       FROM email_verification_tokens WHERE token_hash = $1 AND user_id = $2 FOR UPDATE`,
      [hash, user.id]
    )).rows[0];
    if (!record) throw httpError(400, '驗證連結無效');
    if (record.used_at) throw httpError(409, '此驗證連結已使用過，請直接登入');
    if (record.expired) throw httpError(410, '驗證連結已過期，請重新寄送驗證信');
    await client.query('UPDATE email_verification_tokens SET used_at = clock_timestamp() WHERE id = $1', [record.id]);
    await client.query(
      'UPDATE users SET email_verified_at = COALESCE(email_verified_at, clock_timestamp()) WHERE id = $1',
      [user.id]
    );
    await client.query('COMMIT');
    return { message: 'Email 驗證成功，現在可以報名活動了' };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/* ---------- 重寄驗證信 ---------- */
// 帳號不存在或已驗證時同樣回傳泛化訊息；同一帳號 60 秒內不可重寄，每小時最多 5 封（含註冊時那封）。
async function resendVerification(input = {}, database = pool, send = undefined) {
  const email = normalizeEmail(input.email);
  const { ttlMinutes } = config();
  const { token, hash } = newVerificationToken();
  const message = getMailTransport() === 'console' ? CONSOLE_RESEND_MESSAGE : GENERIC_RESEND_MESSAGE;
  let user;

  const limitCheck = (lastSeconds, hourCount) => {
    if (lastSeconds !== null && lastSeconds < RESEND_COOLDOWN_SECONDS) {
      const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - lastSeconds);
      throw httpError(429, `請稍候 ${wait} 秒再重新寄送`, { retryAfter: wait });
    }
    if (hourCount >= RESEND_PER_HOUR) {
      throw httpError(429, '重寄次數過多，請一小時後再試', { retryAfter: 3600 });
    }
  };

  if (isMock(database)) {
    user = mockUsers.find(item => String(item.email || '').trim().toLowerCase() === email);
    if (!user || user.email_verified_at) return { message };
    const mine = mockVerificationTokens.filter(item => item.user_id === user.id);
    const last = mine.reduce((max, item) => Math.max(max, item.created_at), 0);
    limitCheck(last ? (Date.now() - last) / 1000 : null, mine.filter(item => Date.now() - item.created_at < 3600000).length);
    mine.filter(item => !item.used_at).forEach(item => { item.expires_at = Date.now(); });
    mockVerificationTokens.push({
      user_id: user.id, token_hash: hash, used_at: null,
      created_at: Date.now(), expires_at: Date.now() + ttlMinutes * 60000
    });
  } else {
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      user = (await client.query(
        `SELECT ${USER_COLUMNS} FROM users WHERE lower(trim(email)) = $1 FOR UPDATE`,
        [email]
      )).rows[0];
      if (!user || user.email_verified_at) {
        await client.query('COMMIT');
        return { message };
      }
      const stats = (await client.query(
        `SELECT EXTRACT(EPOCH FROM clock_timestamp() - MAX(created_at)) AS last_seconds,
                COUNT(*) FILTER (WHERE created_at > clock_timestamp() - INTERVAL '1 hour') AS hour_count
         FROM email_verification_tokens WHERE user_id = $1`,
        [user.id]
      )).rows[0];
      limitCheck(stats.last_seconds === null ? null : Number(stats.last_seconds), Number(stats.hour_count));
      // 舊的未使用驗證連結作廢（標為已過期），只保留最新一封有效
      await client.query(
        `UPDATE email_verification_tokens SET expires_at = clock_timestamp()
         WHERE user_id = $1 AND used_at IS NULL AND expires_at > clock_timestamp()`,
        [user.id]
      );
      await client.query(
        `INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, clock_timestamp() + make_interval(mins => $3))`,
        [user.id, hash, ttlMinutes]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  try {
    await sendVerificationMail(user, token, send);
  } catch (error) {
    console.error('重寄驗證信失敗：', error.message);
    throw httpError(503, '驗證信寄送失敗，請稍後再試');
  }
  return { message };
}

/* ---------- 1.3／1.4 個人資料 ---------- */
async function findUser(currentUser, database) {
  if (!currentUser || !Number.isInteger(currentUser.id)) throw httpError(401, '未登入或憑證無效');
  const user = isMock(database)
    ? mockUsers.find(item => item.id === currentUser.id)
    : (await database.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [currentUser.id])).rows[0];
  if (!user) throw httpError(401, '登入帳號不存在或已失效');
  return user;
}

async function getMe(currentUser, database = pool) {
  return publicUser(await findUser(currentUser, database));
}

async function updateMe(currentUser, input = {}, database = pool) {
  if (!input || typeof input !== 'object') throw httpError(400, '資料格式不正確');
  for (const field of ['id', 'role', 'email', 'password', 'password_hash', 'email_verified_at']) {
    if (field in input) throw httpError(400, `不可透過此功能變更 ${field}`);
  }
  const current = await findUser(currentUser, database);
  const next = {
    name: 'name' in input ? validateName(input.name) : current.name,
    campus_identity: 'campus_identity' in input ? validateIdentity(input.campus_identity) : current.campus_identity,
    gender: 'gender' in input ? validateGender(input.gender) : current.gender
  };

  if (isMock(database)) {
    Object.assign(current, next);
    return publicUser(current);
  }
  const row = (await database.query(
    `UPDATE users SET name = $2, campus_identity = $3, gender = $4 WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [current.id, next.name, next.campus_identity, next.gender]
  )).rows[0];
  if (!row) throw httpError(401, '登入帳號不存在或已失效');
  return publicUser(row);
}

module.exports = {
  register,
  login,
  verifyEmail,
  resendVerification,
  getMe,
  updateMe,
  hashPassword,
  verifyPassword,
  publicUser,
  mockVerificationTokens,
  _config: config
};
