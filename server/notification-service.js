// US-09 站內通知：活動異動時通知已報名者（SRD AFR-01）
// - 通知在修改活動的同一個資料庫交易內寫入：活動修改成功就一定有通知，修改失敗就不會留下通知。
// - 只通知目前有效報名（status = 'registered'）的使用者；已取消報名者不通知。
// - 使用者只能讀取、標記自己的通知。
const { Pool } = require('pg');

const pool = new Pool({
  connectionTimeoutMillis: 5000
});

// 記憶體儲存庫（測試環境或 USE_MOCK_DB=true 時使用）
const mockNotifications = [];

// 會觸發通知的欄位：已報名者最需要知道的核心資訊（AFR-01：時間、地點等）
const NOTIFY_FIELDS = [
  { field: 'title', label: '活動名稱' },
  { field: 'starts_at', label: '開始時間', time: true },
  { field: 'ends_at', label: '結束時間', time: true },
  { field: 'location', label: '活動地點' }
];

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function notificationError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function positiveInteger(value, label) {
  const parsed = typeof value === 'string' && !/^\d+$/.test(value) ? NaN : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    throw notificationError(400, `${label}必須是有效的正整數`);
  }
  return parsed;
}

function isMock(activePool) {
  return process.env.USE_MOCK_DB === 'true' || Boolean(activePool?.isMock);
}

function sameValue(before, after, isTime) {
  if (isTime) return new Date(before).getTime() === new Date(after).getTime();
  return String(before ?? '') === String(after ?? '');
}

function display(value, isTime) {
  return isTime ? taipeiTime.format(new Date(value)) : String(value);
}

/**
 * 比較修改前後的活動，回傳需要通知的異動清單。
 * @returns {{field:string,label:string,from:string,to:string}[]}
 */
function describeEventChanges(before, after) {
  return NOTIFY_FIELDS
    .filter(({ field, time }) => !sameValue(before[field], after[field], time))
    .map(({ field, label, time }) => ({
      field,
      label,
      from: display(before[field], time),
      to: display(after[field], time)
    }));
}

/**
 * 產生通知標題與內容；以修改前的名稱稱呼活動，避免改名後使用者認不出是哪一場。
 */
function buildEventUpdateNotice(before, changes) {
  const lines = changes.map(change => `${change.label}：${change.from} → ${change.to}`);
  return {
    type: 'event_updated',
    title: `活動異動：${before.title}`.slice(0, 200),
    message: `你報名的活動「${before.title}」資訊已更新。\n${lines.join('\n')}`
  };
}

/**
 * 在呼叫端的交易內，為活動的每位有效報名者新增一則通知。
 * @param {{query: Function}} client 已 BEGIN 的資料庫連線
 * @returns {Promise<number>} 通知人數
 */
async function notifyRegistrants(client, eventId, notice) {
  const result = await client.query(
    `INSERT INTO notifications (user_id, event_id, type, title, message)
     SELECT DISTINCT r.user_id, r.event_id, $2, $3, $4
     FROM registrations AS r
     WHERE r.event_id = $1 AND r.status = 'registered'
     RETURNING user_id`,
    [eventId, notice.type, notice.title, notice.message]
  );
  return result.rowCount ?? result.rows.length;
}

/**
 * 記憶體版本：供 USE_MOCK_DB 測試使用。registrations 由呼叫端傳入，避免模組循環相依。
 */
function notifyRegistrantsMock(registrations, eventId, notice) {
  const userIds = [...new Set(registrations
    .filter(item => item.event_id === eventId && item.status === 'registered')
    .map(item => item.user_id))];
  for (const userId of userIds) {
    mockNotifications.push({
      id: mockNotifications.reduce((max, item) => Math.max(max, item.id), 0) + 1,
      user_id: userId,
      event_id: eventId,
      ...notice,
      created_at: new Date().toISOString(),
      read_at: null
    });
  }
  return userIds.length;
}

function toNotification(row) {
  return {
    id: row.id,
    event_id: row.event_id,
    type: row.type,
    title: row.title,
    message: row.message,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    read_at: row.read_at ? new Date(row.read_at).toISOString() : null
  };
}

/**
 * 我的通知：由新到舊，最多 limit 筆，並附未讀數量。
 */
async function listMyNotifications(userId, customPool = null, limit = 50) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const mine = mockNotifications
      .filter(item => item.user_id === safeUserId)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
    return {
      unread_count: mine.filter(item => !item.read_at).length,
      data: mine.slice(0, limit).map(toNotification)
    };
  }

  const [list, unread] = await Promise.all([
    activePool.query(
      `SELECT id, event_id, type, title, message, created_at, read_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [safeUserId, limit]
    ),
    activePool.query(
      'SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [safeUserId]
    )
  ]);
  return { unread_count: unread.rows[0].count, data: list.rows.map(toNotification) };
}

/**
 * 將本人的一則通知標為已讀；已讀過的不會改寫時間。他人的通知一律回 404，不透露是否存在。
 */
async function markNotificationRead(userId, notificationId, customPool = null) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const safeId = positiveInteger(notificationId, '通知編號');
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const found = mockNotifications.find(item => item.id === safeId && item.user_id === safeUserId);
    if (!found) throw notificationError(404, '找不到該通知');
    found.read_at = found.read_at || new Date().toISOString();
    return toNotification(found);
  }

  const result = await activePool.query(
    `UPDATE notifications
     SET read_at = COALESCE(read_at, NOW())
     WHERE id = $1 AND user_id = $2
     RETURNING id, event_id, type, title, message, created_at, read_at`,
    [safeId, safeUserId]
  );
  if (result.rows.length === 0) throw notificationError(404, '找不到該通知');
  return toNotification(result.rows[0]);
}

/**
 * 將本人所有未讀通知標為已讀，回傳更新筆數。
 */
async function markAllNotificationsRead(userId, customPool = null) {
  const safeUserId = positiveInteger(userId, '使用者編號');
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const now = new Date().toISOString();
    const unread = mockNotifications.filter(item => item.user_id === safeUserId && !item.read_at);
    unread.forEach(item => { item.read_at = now; });
    return { updated: unread.length };
  }

  const result = await activePool.query(
    'UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL',
    [safeUserId]
  );
  return { updated: result.rowCount };
}

module.exports = {
  NOTIFY_FIELDS,
  describeEventChanges,
  buildEventUpdateNotice,
  notifyRegistrants,
  notifyRegistrantsMock,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  mockNotifications
};
