const { Pool, Client } = require('pg');
const {
  planEventNotice,
  notifyRegistrants,
  notifyRegistrantsMock,
  deliverPendingEmails
} = require('./notification-service');

const pool = new Pool(require('./db-options')());

// 開啟一段交易。一般傳入連線池：取出連線並 BEGIN；
// 若呼叫端傳入已連線的單一 Client（例如整合測試把整個流程包在外層交易內），
// 改用 SAVEPOINT，避免 COMMIT 掉呼叫端的交易；Client 不在交易中時才自行 BEGIN。
async function beginTransaction(activePool) {
  if (activePool instanceof Client) {
    const run = text => activePool.query(text);
    try {
      await run('SAVEPOINT event_service_tx');
      return {
        client: activePool,
        commit: () => run('RELEASE SAVEPOINT event_service_tx'),
        rollback: () => run('ROLLBACK TO SAVEPOINT event_service_tx'),
        release() {}
      };
    } catch (error) {
      if (error.code !== '25P01') throw error; // 25P01：目前不在交易中
      await run('BEGIN');
      return { client: activePool, commit: () => run('COMMIT'), rollback: () => run('ROLLBACK'), release() {} };
    }
  }
  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
  } catch (error) {
    client.release();
    throw error;
  }
  return {
    client,
    commit: () => client.query('COMMIT'),
    rollback: () => client.query('ROLLBACK'),
    release: () => client.release()
  };
}

// 記憶體儲存庫 (當未連線資料庫或在測試環境時提供備用)
const mockEvents = [];
let mockIdCounter = 101;

const CATEGORIES = [
  { value: 'lecture', label: '講座' },
  { value: 'club', label: '社團' },
  { value: 'sports', label: '體育' },
  { value: 'other', label: '其他' }
];
const CATEGORY_VALUES = new Set(CATEGORIES.map(option => option.value));

// 活動欄位（API v2.3 分類 + US-11 名額上限）
const EVENT_COLUMNS = `id, title, description, location, organizer, category, starts_at, ends_at,
  registration_opens_at, registration_closes_at, is_published, capacity, created_at`;
// US-11：公開查詢附上正式報名與候補人數（不含任何報名者個資）
const COUNT_COLUMNS = `
  (SELECT count(*) FROM registrations AS r
    WHERE r.event_id = events.id AND r.status = 'registered')::int AS registered_count,
  (SELECT count(*) FROM registrations AS r
    WHERE r.event_id = events.id AND r.status = 'waitlisted')::int AS waitlist_count`;
const MAX_CAPACITY = 100000;

// ISO 8601 時間字串須帶時區 (Z 或 ±hh:mm)
const TIMEZONE_PATTERN = /(Z|[+-]\d{2}:?\d{2})$/i;

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function requireCategory(value) {
  if (CATEGORY_VALUES.has(value)) return value;
  const error = badRequest(value ? '不允許的分類' : '活動分類為必填欄位');
  error.fields = { category: `可用值：${[...CATEGORY_VALUES].join('、')}` };
  throw error;
}

function requireText(value, label, field, maxLength) {
  if (!value || typeof value !== 'string' || value.trim() === '') {
    throw badRequest(`${label} (${field}) 為必填欄位且不可為空`);
  }
  if (maxLength && value.trim().length > maxLength) {
    throw badRequest(`${label} (${field}) 不可超過 ${maxLength} 字元`);
  }
  return value.trim();
}

function requireTime(value, label, field) {
  if (!value) {
    throw badRequest(`${label} (${field}) 為必填欄位`);
  }
  const date = new Date(value);
  if (typeof value !== 'string' || isNaN(date.getTime())) {
    throw badRequest(`${label}格式無效，請使用 ISO 8601 時間格式 (例如: 2026-12-01T13:30:00+08:00)`);
  }
  if (!TIMEZONE_PATTERN.test(value.trim())) {
    throw badRequest(`${label}必須帶時區 (例如: 2026-12-01T13:30:00+08:00 或 2026-12-01T05:30:00Z)`);
  }
  return date;
}

/**
 * 驗證活動資料欄位與時間設定 (US-07 / UI-05 建立與修改共用)
 * 時間順序：registration_opens_at < registration_closes_at <= starts_at < ends_at
 * @param {object} data
 * @returns {object} 清理與標準化後的資料
 */
function validateEventData(data, { editing = false } = {}) {
  if (!data || typeof data !== 'object') {
    throw badRequest('活動資料不得為空');
  }

  // 1. 必填文字欄位
  const title = requireText(data.title, '活動名稱', 'title', 100);
  const description = requireText(data.description, '活動說明', 'description', 2000);
  const location = requireText(data.location, '活動地點', 'location', 200);

  // 2. 必填時間欄位 (須帶時區)
  const startDate = requireTime(data.starts_at, '活動開始時間', 'starts_at');
  const endDate = requireTime(data.ends_at, '活動結束時間', 'ends_at');
  const opensDate = requireTime(data.registration_opens_at, '報名開始時間', 'registration_opens_at');
  const closesDate = requireTime(data.registration_closes_at, '報名截止時間', 'registration_closes_at');

  // 3. 公開狀態 (選填，預設 false)
  if (data.is_published !== undefined && typeof data.is_published !== 'boolean') {
    throw badRequest('公開狀態 (is_published) 必須為布林值 true 或 false');
  }
  const isPublished = data.is_published === true;

  // US-11 名額上限 (選填)：未提供或 null 表示不限名額
  let capacity = null;
  if (data.capacity !== undefined && data.capacity !== null) {
    if (!Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > MAX_CAPACITY) {
      throw badRequest(`名額上限 (capacity) 必須是 1 到 ${MAX_CAPACITY} 的整數；不限名額請傳 null`);
    }
    capacity = data.capacity;
  }

  // 4. 時間順序檢查
  if (endDate.getTime() <= startDate.getTime()) {
    throw badRequest('活動結束時間 (ends_at) 必須晚於開始時間 (starts_at)');
  }
  if (closesDate.getTime() <= opensDate.getTime()) {
    throw badRequest('報名截止時間 (registration_closes_at) 必須晚於報名開始時間 (registration_opens_at)');
  }
  if (closesDate.getTime() > startDate.getTime()) {
    throw badRequest('報名截止時間 (registration_closes_at) 不可晚於活動開始時間 (starts_at)');
  }

  return {
    title,
    description,
    location,
    ...(editing && !Object.hasOwn(data, 'organizer') ? {} : {
      organizer: requireText(data.organizer, '主辦單位', 'organizer', 100)
    }),
    category: requireCategory(data.category),
    starts_at: startDate.toISOString(),
    ends_at: endDate.toISOString(),
    registration_opens_at: opensDate.toISOString(),
    registration_closes_at: closesDate.toISOString(),
    is_published: isPublished,
    capacity
  };
}

/**
 * 檢查使用者是否有建立／修改活動之權限 (Admin 或 Event Manager)
 */
function checkPermission(currentUser, action = '新增') {
  if (!currentUser) {
    const error = new Error('未登入或憑證無效');
    error.statusCode = 401;
    throw error;
  }

  const allowedRoles = ['admin', 'event_manager'];
  if (!allowedRoles.includes(currentUser.role)) {
    const error = new Error(`權限不足，僅管理員或活動管理者可${action}活動`);
    error.statusCode = 403;
    throw error;
  }
}

function toIso(value) {
  return value ? new Date(value).toISOString() : null;
}

/**
 * 將資料庫列轉為 API 回傳格式
 */
function toEvent(row) {
  const event = {
    id: row.id,
    title: row.title,
    description: row.description,
    location: row.location,
    organizer: row.organizer ?? null,
    category: row.category,
    starts_at: toIso(row.starts_at),
    ends_at: toIso(row.ends_at),
    registration_opens_at: toIso(row.registration_opens_at),
    registration_closes_at: toIso(row.registration_closes_at),
    is_published: row.is_published === true,
    capacity: row.capacity ?? null,
    created_at: toIso(row.created_at)
  };
  if (Object.prototype.hasOwnProperty.call(row, 'registered_count')) {
    event.registered_count = row.registered_count;
    event.waitlist_count = row.waitlist_count;
    event.remaining_spots = event.capacity === null
      ? null : Math.max(0, event.capacity - row.registered_count);
  }
  // 負責人只在建立／修改的回應中提供（查詢有選取 manager_id 時）
  if (Object.prototype.hasOwnProperty.call(row, 'manager_id')) {
    event.manager_id = row.manager_id;
  }
  return event;
}

/**
 * 登入者編號必須是有效的 PostgreSQL INTEGER（活動負責人來源）
 */
function requireUserId(currentUser) {
  if (!Number.isInteger(currentUser.id) || currentUser.id <= 0 || currentUser.id > 2147483647) {
    const error = new Error('登入者編號無效');
    error.statusCode = 401;
    throw error;
  }
}

/**
 * 修改權限：admin 可修改所有活動；event_manager 只能修改負責人為本人的活動（SRD US-07、BFR-06）。
 * 尚未指定負責人（manager_id 為 NULL）的舊活動僅 admin 可修改，與 US-08 名單規則一致。
 */
function checkOwnership(event, currentUser) {
  if (currentUser.role === 'admin') return;
  if (event.manager_id == null || event.manager_id !== currentUser.id) {
    const error = new Error('權限不足，活動管理者只能修改自己負責的活動');
    error.statusCode = 403;
    throw error;
  }
}

function isMock(activePool) {
  return process.env.USE_MOCK_DB === 'true' || activePool.isMock;
}

function wrapDbError(dbError) {
  if (dbError.code === 'ECONNREFUSED' || dbError.message.includes('connect')) {
    const error = new Error('資料庫連線失敗，請確認 PostgreSQL 是否已啟動且 .env 設定正確');
    error.statusCode = 503;
    return error;
  }
  return dbError;
}

/**
 * 建立新活動 (US-07 / UI-05)
 */
async function createEvent(data, currentUser, customPool = null) {
  checkPermission(currentUser, '新增');
  // 負責人只能來自登入身分，不使用 request body 的 manager_id。
  requireUserId(currentUser);
  const validated = validateEventData(data);
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const newEvent = {
      id: mockIdCounter++,
      ...validated,
      manager_id: currentUser.id,
      created_at: new Date().toISOString()
    };
    mockEvents.push(newEvent);
    return { ...newEvent };
  }

  try {
    const result = await activePool.query(
      // 以資料庫目前角色為準（US-06 撤權後舊 Token 立即失效），負責人為登入建立者
      `INSERT INTO events (title, description, location, starts_at, ends_at, manager_id,
         registration_opens_at, registration_closes_at, is_published, category, capacity, organizer, created_at)
       SELECT $1, $2, $3, $4, $5, users.id, $7, $8, $9, $10, $11, $12, NOW()
       FROM users
       WHERE users.id = $6
         AND users.role IN ('admin', 'event_manager')
       RETURNING ${EVENT_COLUMNS}, manager_id`,
      [
        validated.title,
        validated.description,
        validated.location,
        validated.starts_at,
        validated.ends_at,
        currentUser.id,
        validated.registration_opens_at,
        validated.registration_closes_at,
        validated.is_published,
        validated.category,
        validated.capacity,
        validated.organizer
      ]
    );

    if (result.rows.length === 0) {
      const error = new Error('權限不足，僅管理員或活動管理者可建立活動');
      error.statusCode = 403;
      throw error;
    }

    return toEvent(result.rows[0]);
  } catch (dbError) {
    throw wrapDbError(dbError);
  }
}

/**
 * 修改活動資訊 (UI-05，API 2.4 PUT /api/events/{id})
 * 欄位同新增活動，整筆覆寫可編輯欄位。
 * US-09（AFR-01）：已公開活動的名稱、時間或地點有異動，或活動由公開改為未公開（下架）時，
 * 在同一交易內通知正式與候補報名者；規則見 notification-service.js 的 planEventNotice。
 * 回傳的活動另含 changed_fields（有變更的核心欄位）、notification_type（發送的通知類型，未發送為 null）、
 * notified_count（通知人數）與 email（交易提交後的寄送結果，未發送為 null）。
 */
async function updateEvent(id, data, currentUser, customPool = null) {
  checkPermission(currentUser, '修改');
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    throw badRequest('活動編號必須為正整數');
  }
  const validated = validateEventData(data, { editing: true });
  const activePool = customPool || pool;

  const notFound = () => {
    const error = new Error('找不到該活動');
    error.statusCode = 404;
    return error;
  };

  // US-11：名額不可調到少於目前正式報名人數（不會把已報名者踢掉）
  const capacityTooSmall = registered => {
    const error = new Error(`名額上限不可少於目前正式報名人數（${registered} 人）`);
    error.statusCode = 409;
    return error;
  };
  // 晚載入以避免與 registration-service 互相引用
  const waitlist = require('./waitlist');

  if (isMock(activePool)) {
    const target = mockEvents.find(e => String(e.id) === String(id));
    if (!target) throw notFound();
    checkOwnership(target, currentUser);
    const { mockRegistrations, mockUsers } = require('./registration-service');
    const registered = mockRegistrations.filter(r => r.event_id === target.id && r.status === 'registered').length;
    if (validated.capacity !== null && validated.capacity < registered) throw capacityTooSmall(registered);
    const before = { ...target };
    Object.assign(target, validated);
    // US-09：先通知異動（對象為修改當下的正式與候補報名者），再遞補候補者；
    // 因本次修改而遞補的人，另會收到 US-11 的遞補通知信
    const { changes, notice } = planEventNotice(before, target);
    const notifiedCount = notice ? notifyRegistrantsMock(mockRegistrations, target.id, notice) : 0;
    // 名額增加（或改為不限）時依序遞補候補者
    await waitlist.notifyPromotions(waitlist.promoteMockWaitlisted(target, mockRegistrations, mockUsers));
    const email = notifiedCount > 0 ? await deliverPendingEmails(activePool, { eventId: target.id }) : null;
    return {
      ...target,
      changed_fields: changes.map(c => c.field),
      notification_type: notice?.type ?? null,
      notified_count: notifiedCount,
      email
    };
  }

  let tx;
  let promotions = [];
  let updated;
  try {
    tx = await beginTransaction(activePool);
    const { client } = tx;
    // 鎖定活動列並讀出修改前的資料：與報名、取消、遞補依序進行，名額判斷才不會被併發操作打亂；
    // 也確保「修改前已報名的人」一定收到異動通知（US-09）
    const existing = await client.query(
      `SELECT id, manager_id, title, location, starts_at, ends_at, is_published
       FROM events WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (existing.rows.length === 0) throw notFound();
    const before = existing.rows[0];
    // 負責人欄位不允許經由此 API 變更
    checkOwnership(before, currentUser);

    if (validated.capacity !== null) {
      const { registered } = (await client.query(
        `SELECT count(*)::int AS registered FROM registrations
         WHERE event_id = $1 AND status = 'registered'`,
        [id]
      )).rows[0];
      if (validated.capacity < registered) throw capacityTooSmall(registered);
    }

    const result = await client.query(
      `UPDATE events
       SET title = $1, description = $2, location = $3, starts_at = $4, ends_at = $5,
           registration_opens_at = $6, registration_closes_at = $7, is_published = $8,
           category = $9, capacity = $10, organizer = COALESCE($12, organizer)
       WHERE id = $11
       RETURNING ${EVENT_COLUMNS}, manager_id`,
      [
        validated.title,
        validated.description,
        validated.location,
        validated.starts_at,
        validated.ends_at,
        validated.registration_opens_at,
        validated.registration_closes_at,
        validated.is_published,
        validated.category,
        validated.capacity,
        id,
        validated.organizer ?? null
      ]
    );
    if (result.rows.length === 0) throw notFound();
    const after = result.rows[0];

    // US-09：依公開狀態與核心欄位決定是否通知正式與候補報名者（站內通知＋Email 待寄佇列）；
    // 寫入失敗會連同活動修改一起復原。須在遞補之前執行，通知對象才是修改當下的名單。
    const { changes, notice } = planEventNotice(before, after);
    const notifiedCount = notice ? await notifyRegistrants(client, id, notice) : 0;

    promotions = await waitlist.promoteWaitlisted(client, id);
    await tx.commit();
    updated = {
      ...toEvent(after),
      changed_fields: changes.map(c => c.field),
      notification_type: notice?.type ?? null,
      notified_count: notifiedCount
    };
  } catch (dbError) {
    if (tx) await tx.rollback().catch(() => {});
    if (dbError.statusCode) throw dbError;
    throw wrapDbError(dbError);
  } finally {
    tx?.release();
  }
  await waitlist.notifyPromotions(promotions);
  // US-09／NFR-07：交易提交後才寄 Email；寄送失敗只記錄並排入重試，不影響已保存的修改
  updated.email = updated.notified_count > 0
    ? await deliverPendingEmails(activePool, { eventId: id })
    : null;
  return updated;
}

// 模擬資料版：附上與 SQL 相同的名額欄位
function withMockCounts(event) {
  const { mockRegistrations } = require('./registration-service');
  const mine = mockRegistrations.filter(r => r.event_id === event.id);
  const registered = mine.filter(r => r.status === 'registered').length;
  const capacity = event.capacity ?? null;
  return {
    ...event,
    capacity,
    registered_count: registered,
    waitlist_count: mine.filter(r => r.status === 'waitlisted').length,
    remaining_spots: capacity === null ? null : Math.max(0, capacity - registered)
  };
}

/**
 * 取得活動列表 (可搜尋)
 */
async function getAllEvents(searchQuery = '', customPool = null, categoryQuery = '') {
  const activePool = customPool || pool;
  const query = typeof searchQuery === 'string' ? searchQuery.trim() : '';
  const category = typeof categoryQuery === 'string' ? categoryQuery.trim() : categoryQuery;
  const filter = category === '' || category === 'all' ? '' : requireCategory(category);

  if (isMock(activePool)) {
    const keyword = query.toLowerCase();
    return mockEvents
      .filter(event => event.is_published === true && (!filter || event.category === filter) &&
        (!keyword || [event.title, event.description, event.location].some(value => value.toLowerCase().includes(keyword))))
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at) || a.id - b.id)
      .map(({ manager_id, ...event }) => withMockCounts(event));
  }

  try {
    let sql = `SELECT ${EVENT_COLUMNS}, ${COUNT_COLUMNS} FROM events WHERE is_published = true`;
    const params = [];

    if (query) {
      sql += ' AND (title ILIKE $1 OR description ILIKE $1 OR location ILIKE $1)';
      params.push(`%${query.replace(/[\\%_]/g, '\\$&')}%`);
    }
    if (filter) {
      params.push(filter);
      sql += ` AND category = $${params.length}`;
    }

    sql += ' ORDER BY starts_at ASC, id ASC';

    const result = await activePool.query(sql, params);
    return result.rows.map(toEvent);
  } catch (dbError) {
    throw wrapDbError(dbError);
  }
}

/**
 * 取得單一活動資訊
 */
async function findEventById(id, includeDrafts, customPool) {
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const found = mockEvents.find(event => String(event.id) === String(id) &&
      (includeDrafts || event.is_published === true));
    if (!found) return null;
    const { manager_id, ...event } = withMockCounts(found);
    return includeDrafts ? { ...event, manager_id } : event;
  }

  const columns = includeDrafts ? `${EVENT_COLUMNS}, manager_id` : EVENT_COLUMNS;
  const visibility = includeDrafts ? '' : ' AND is_published = true';
  const result = await activePool.query(
    `SELECT ${columns}, ${COUNT_COLUMNS} FROM events WHERE id = $1${visibility}`,
    [id]
  );

  if (result.rows.length === 0) return null;
  return toEvent(result.rows[0]);
}

function getEventById(id, customPool = null) {
  return findEventById(id, false, customPool);
}

async function getManagedEventById(id, currentUser, customPool = null) {
  checkPermission(currentUser, '編輯');
  const event = await findEventById(id, true, customPool);
  if (event) checkOwnership(event, currentUser);
  return event;
}

/** 關閉資料庫連線池 */
async function closeDatabase() {
  await pool.end();
}

module.exports = {
  CATEGORIES,
  validateEventData,
  checkPermission,
  createEvent,
  updateEvent,
  getAllEvents,
  getEventById,
  getManagedEventById,
  closeDatabase,
  mockEvents
};
