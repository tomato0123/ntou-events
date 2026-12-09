const { Pool } = require('pg');
const { mockEvents } = require('./event-service');

const pool = new Pool({
  connectionTimeoutMillis: 5000
});

// 記憶體儲存庫 (提供測試環境或未連線資料庫時備用)
const mockRegistrations = [];
// 測試用目前使用者資料；授權不採用 Token 內可能過時的 role。
const mockUsers = [];
const mockAttendanceChanges = new WeakMap();

function positiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    const error = new Error(`${label}必須是有效的正整數`);
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

function registrationData(row) {
  return {
    id: row.id,
    user_id: row.user_id,
    event_id: row.event_id,
    status: row.status,
    registered_at: row.registered_at
  };
}

function registrationError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function checkRegistrationWindow(event, now) {
  if (event?.is_published !== true) {
    throw registrationError(404, '找不到該活動');
  }

  const opensAt = new Date(event.registration_opens_at ?? NaN).getTime();
  const closesAt = new Date(event.registration_closes_at ?? NaN).getTime();
  const startsAt = new Date(event.starts_at ?? NaN).getTime();
  if (![opensAt, closesAt, startsAt].every(Number.isFinite)) {
    throw registrationError(409, '活動尚未設定完整報名期間');
  }
  if (now < opensAt) throw registrationError(409, '活動尚未開放報名');
  if (now >= startsAt) throw registrationError(409, '活動已開始，無法報名');
  if (now >= closesAt) throw registrationError(409, '活動報名已截止');
}

function checkCancellationWindow(event, now) {
  const startsAt = new Date(event.starts_at ?? NaN).getTime();
  if (!Number.isFinite(startsAt)) {
    throw registrationError(409, '活動尚未設定開始時間，無法取消報名');
  }
  if (now >= startsAt) throw registrationError(409, '活動已開始，無法取消報名');
}

function checkManagerPermission(currentUser) {
  if (!currentUser) {
    const error = new Error('未登入或憑證無效');
    error.statusCode = 401;
    throw error;
  }

  const allowedRoles = ['admin', 'event_manager'];
  if (!allowedRoles.includes(currentUser.role)) {
    const error = new Error('權限不足，僅管理員或活動管理者可查看報名名單');
    error.statusCode = 403;
    throw error;
  }
}

function checkEventOwner(event, currentUser) {
  if (!event) {
    const error = new Error('找不到該活動');
    error.statusCode = 404;
    throw error;
  }
  if (currentUser.role === 'admin') return;
  if (!Number.isInteger(currentUser.id) || currentUser.id <= 0 ||
      event.manager_id == null || event.manager_id !== currentUser.id) {
    const error = new Error('權限不足，僅可查看自己負責活動的報名名單');
    error.statusCode = 403;
    throw error;
  }
}

async function resolveCurrentUser(currentUser, activePool, isMockMode, lock = false) {
  if (!currentUser || !Number.isInteger(currentUser.id) ||
      currentUser.id <= 0 || currentUser.id > 2147483647) {
    const error = new Error('未登入或憑證無效');
    error.statusCode = 401;
    throw error;
  }
  const user = isMockMode
    ? mockUsers.find(item => item.id === currentUser.id)
    : (await activePool.query(
      `SELECT id, role FROM users WHERE id = $1${lock ? ' FOR SHARE' : ''}`,
      [currentUser.id]
    )).rows[0];
  if (!user) {
    const error = new Error('登入帳號不存在或已失效');
    error.statusCode = 401;
    throw error;
  }
  return user;
}

async function getCurrentUser(currentUser, customPool = null) {
  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;
  return resolveCurrentUser(currentUser, activePool, isMockMode);
}

async function getCurrentManager(currentUser, activePool, isMockMode, lock = false) {
  const user = await resolveCurrentUser(currentUser, activePool, isMockMode, lock);
  checkManagerPermission(user);
  return user;
}

// UI-06 專用選單；不經公開活動端點，也不讓前端自行判斷歸屬。
async function getManagedEvents(currentUser, customPool = null) {
  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;
  const user = await getCurrentManager(currentUser, activePool, isMockMode);
  const rows = isMockMode
    ? mockEvents.filter(event => user.role === 'admin' || event.manager_id === user.id)
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at) || a.id - b.id)
    : (await activePool.query(
      `SELECT id, title, location, starts_at, ends_at FROM events
       WHERE ($1::boolean OR manager_id = $2)
       ORDER BY starts_at ASC, id ASC`, [user.role === 'admin', user.id])).rows;
  return { data: rows.map(row => ({
    id: row.id, title: row.title, location: row.location,
    starts_at: new Date(row.starts_at).toISOString(),
    ends_at: new Date(row.ends_at).toISOString()
  })) };
}

async function registerForEvent(userId, eventId, customPool = null) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const safeEventId = positiveInteger(eventId, '活動編號');
  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;

  if (isMockMode) {
    // US-02／BFR-03：須完成校園 Email 驗證才能報名
    const member = mockUsers.find(user => user.id === safeUserId);
    if (!member) {
      throw registrationError(401, '登入帳號不存在或已失效');
    }
    if (!member.email_verified_at) {
      throw registrationError(403, '請先完成校園 Email 驗證才能報名活動');
    }
    const event = mockEvents.find(item => item.id === safeEventId);
    const now = Date.now();
    checkRegistrationWindow(event, now);
    if (mockRegistrations.some(registration =>
      registration.user_id === safeUserId &&
      registration.event_id === safeEventId &&
      registration.status === 'registered')) {
      throw registrationError(409, '您已報名過此活動，請勿重複報名');
    }

    const registration = {
      id: mockRegistrations.reduce((max, item) => Math.max(max, item.id), 0) + 1,
      user_id: safeUserId,
      event_id: safeEventId,
      status: 'registered',
      registered_at: new Date(now).toISOString()
    };
    mockRegistrations.push(registration);
    return registrationData(registration);
  }

  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    // US-02／BFR-03：在同一交易內鎖定並確認帳號已完成校園 Email 驗證；未驗證不建立紀錄
    const member = (await client.query(
      'SELECT email_verified_at FROM users WHERE id = $1 FOR SHARE',
      [safeUserId]
    )).rows[0];
    if (!member) {
      throw registrationError(401, '登入帳號不存在或已失效');
    }
    if (!member.email_verified_at) {
      throw registrationError(403, '請先完成校園 Email 驗證才能報名活動');
    }
    // 鎖定活動設定，避免檢查後、報名寫入前被改期或下架。
    const event = (await client.query(
      `SELECT is_published, registration_opens_at, registration_closes_at, starts_at
       FROM events WHERE id = $1 FOR SHARE`,
      [safeEventId]
    )).rows[0];
    checkRegistrationWindow(event, Date.now());

    const result = await client.query(
      `INSERT INTO registrations (user_id, event_id, status)
       VALUES ($1, $2, 'registered')
       RETURNING id, user_id, event_id, status, registered_at`,
      [safeUserId, safeEventId]
    );
    await client.query('COMMIT');
    return registrationData(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      throw registrationError(409, '您已報名過此活動，請勿重複報名');
    }
    if (error.code === '23503') {
      throw registrationError(404, '找不到使用者或活動');
    }
    throw error;
  } finally {
    client.release();
  }
}

async function cancelMyRegistration(userId, registrationId, customPool = null) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const safeRegistrationId = positiveInteger(registrationId, '報名編號');
  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;

  if (isMockMode) {
    const registration = mockRegistrations.find(item =>
      item.id === safeRegistrationId &&
      item.user_id === safeUserId &&
      item.status === 'registered');
    const event = registration && mockEvents.find(item => item.id === registration.event_id);
    if (!event) throw registrationError(404, '找不到可取消的本人有效報名');
    checkCancellationWindow(event, Date.now());
    registration.status = 'cancelled';
    return registrationData(registration);
  }

  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    const event = (await client.query(
      `SELECT e.starts_at
       FROM registrations AS r JOIN events AS e ON r.event_id = e.id
       WHERE r.id = $1 AND r.user_id = $2 AND r.status = 'registered'
       FOR SHARE OF e FOR NO KEY UPDATE OF r`,
      [safeRegistrationId, safeUserId]
    )).rows[0];
    if (!event) throw registrationError(404, '找不到可取消的本人有效報名');
    checkCancellationWindow(event, Date.now());

    const result = await client.query(
      `UPDATE registrations SET status = 'cancelled' WHERE id = $1
       RETURNING id, user_id, event_id, status, registered_at`,
      [safeRegistrationId]
    );
    await client.query('COMMIT');
    return registrationData(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getMyRegistrations(userId, customPool = null) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;

  if (isMockMode) {
    const list = mockRegistrations.filter(r => r.user_id === safeUserId)
      .map(r => ({ ...r, attendance_status: visibleAttendanceStatus(r) }));
    return { data: list };
  }

  const result = await activePool.query(
    `SELECT
       r.id,
       r.user_id,
       r.event_id,
       r.status,
       r.attendance_status,
       r.registered_at,
       e.title,
       e.location,
       e.starts_at,
       e.ends_at
     FROM registrations AS r
     JOIN events AS e ON r.event_id = e.id
     WHERE r.user_id = $1
     ORDER BY r.registered_at DESC, r.id DESC`,
    [safeUserId]
  );

  return {
    data: result.rows.map(row => ({
      id: row.id,
      user_id: row.user_id,
      event_id: row.event_id,
      status: row.status,
      attendance_status: visibleAttendanceStatus(row),
      registered_at: row.registered_at,
      event: {
        title: row.title,
        location: row.location,
        starts_at: row.starts_at,
        ends_at: row.ends_at
      }
    }))
  };
}

/**
 * [US-08] 管理者查看特定活動的正式與取消名單
 */
async function getEventRegistrations(eventId, currentUser, customPool = null, status) {
  if (!currentUser || !Number.isInteger(currentUser.id) ||
      currentUser.id <= 0 || currentUser.id > 2147483647) {
    const error = new Error('未登入或憑證無效');
    error.statusCode = 401;
    throw error;
  }

  if (!Number.isInteger(eventId) || eventId <= 0 || eventId > 2147483647) {
    const error = new Error('活動編號必須是正整數');
    error.statusCode = 400;
    throw error;
  }
  if (status !== undefined && !['registered', 'cancelled'].includes(status)) {
    const error = new Error('status 僅允許 registered 或 cancelled');
    error.statusCode = 400;
    throw error;
  }

  const activePool = customPool || pool;
  const isMockMode = process.env.USE_MOCK_DB === 'true' || activePool.isMock;

  const user = await getCurrentManager(currentUser, activePool, isMockMode);

  if (isMockMode) {
    const event = mockEvents.find(item => item.id === eventId);
    checkEventOwner(event, user);
    const rows = mockRegistrations
      .filter(r => r.event_id === eventId && (status === undefined || r.status === status))
      .sort((a, b) => new Date(a.registered_at) - new Date(b.registered_at) || a.id - b.id)
      .map(r => {
        const member = mockUsers.find(item => item.id === r.user_id);
        return { ...r, user_name: member?.name, user_email: member?.email,
          campus_identity: member?.campus_identity, gender: member?.gender };
      });
    return formatRoster(event, rows);
  }

  const eventCheck = await activePool.query(
    'SELECT id, title, manager_id, ends_at FROM events WHERE id = $1',
    [eventId]
  );
  checkEventOwner(eventCheck.rows[0], user);

  const result = await activePool.query(
    `SELECT
       r.id,
       r.user_id,
       r.event_id,
       r.status,
       r.attendance_status,
       r.registered_at,
       u.name AS user_name,
       u.email AS user_email,
       u.campus_identity,
       u.gender
     FROM registrations AS r
     LEFT JOIN users AS u ON r.user_id = u.id
     WHERE r.event_id = $1
       AND ($2::text IS NULL OR r.status = $2)
     ORDER BY r.registered_at ASC, r.id ASC`,
    [eventId, status ?? null]
  );

  return formatRoster(eventCheck.rows[0], result.rows);
}

function eventHasEnded(event) {
  return new Date(event.ends_at ?? NaN).getTime() <= Date.now();
}

function visibleAttendanceStatus(row) {
  return row.status === 'registered' ? row.attendance_status ?? null : null;
}

function formatRoster(event, rows) {
  const data = rows.map(row => ({
    registration_id: row.id,
    status: row.status,
    attendance_status: visibleAttendanceStatus(row),
    registered_at: row.registered_at ? new Date(row.registered_at).toISOString() : null,
    user: {
      id: row.user_id,
      name: row.user_name ?? null,
      email: row.user_email ?? null,
      campus_identity: row.campus_identity ?? null,
      gender: row.gender ?? null
    }
  }));

  return { event_id: event.id, attendance_open: eventHasEnded(event), total_count: data.length, data };
}

async function withAttendanceRegistration(eventId, registrationId, currentUser, database, update, handle) {
  const pathId = (value, label) => positiveInteger(/^\d+$/.test(String(value)) ? value : NaN, label);
  const safeEventId = pathId(eventId, '活動編號');
  const safeRegistrationId = pathId(registrationId, '報名編號');
  const isMockMode = process.env.USE_MOCK_DB === 'true' || database.isMock;

  const findRegistration = async client => {
    // 寫入依序鎖定目前角色、活動與報名，避免撤權、改期或取消時使用過期狀態。
    const user = await getCurrentManager(currentUser, client, isMockMode, !isMockMode);
    const event = isMockMode
      ? mockEvents.find(item => item.id === safeEventId)
      : (await client.query('SELECT id, manager_id, ends_at FROM events WHERE id = $1 FOR SHARE',
        [safeEventId])).rows[0];
    checkEventOwner(event, user);

    const registration = isMockMode
      ? mockRegistrations.find(item => item.id === safeRegistrationId && item.event_id === safeEventId)
      : (await client.query(
        `SELECT id, event_id, status, attendance_status FROM registrations
         WHERE id = $1 AND event_id = $2${update ? ' FOR NO KEY UPDATE' : ''}`,
        [safeRegistrationId, safeEventId])).rows[0];
    if (!registration) throw registrationError(404, '找不到該活動的報名紀錄');
    return handle(client, event, registration, user, isMockMode);
  };

  if (isMockMode) return findRegistration(database);

  const client = await database.connect();
  try {
    await client.query('BEGIN');
    const data = await findRegistration(client);
    await client.query('COMMIT');
    return data;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function setRegistrationAttendance(eventId, registrationId, currentUser, status, database = pool) {
  if (status !== 'present' && status !== 'absent') {
    throw registrationError(400, 'attendance_status 僅允許 present 或 absent');
  }
  return withAttendanceRegistration(eventId, registrationId, currentUser, database, true,
    async (client, event, registration, user, isMockMode) => {
      if (!eventHasEnded(event)) throw registrationError(409, '活動結束後才能登記出席');
      if (registration.status !== 'registered') {
        throw registrationError(409, '僅可登記正式報名者的出席狀態');
      }
      const previous = registration.attendance_status ?? null;
      if (previous !== status) {
        if (isMockMode) {
          const changes = mockAttendanceChanges.get(registration) ?? [];
          changes.unshift({ operator_id: user.id, old_status: previous, new_status: status,
            changed_at: new Date().toISOString() });
          mockAttendanceChanges.set(registration, changes);
          registration.attendance_status = status;
        } else {
          await client.query('UPDATE registrations SET attendance_status = $1 WHERE id = $2',
            [status, registration.id]);
          await client.query(
            `INSERT INTO attendance_change_logs (registration_id, operator_id, old_status, new_status)
             VALUES ($1, $2, $3, $4)`, [registration.id, user.id, previous, status]);
        }
      }
      return { registration_id: registration.id, attendance_status: status };
    });
}

async function listAttendanceChanges(eventId, registrationId, currentUser, database = pool) {
  return withAttendanceRegistration(eventId, registrationId, currentUser, database, false,
    async (client, event, registration, user, isMockMode) => {
      const data = isMockMode
        ? (mockAttendanceChanges.get(registration) ?? []).slice()
        : (await client.query(
          `SELECT operator_id, old_status, new_status, changed_at FROM attendance_change_logs
           WHERE registration_id = $1 ORDER BY id DESC`, [registration.id])).rows;
      return { registration_id: registration.id, data };
    });
}

async function closeDatabase() {
  await pool.end();
}

module.exports = {
  registerForEvent,
  cancelMyRegistration,
  getCurrentUser,
  getMyRegistrations,
  getEventRegistrations,
  getManagedEvents,
  setRegistrationAttendance,
  listAttendanceChanges,
  closeDatabase,
  mockRegistrations,
  mockUsers
};
