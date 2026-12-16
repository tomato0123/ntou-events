// US-09 活動異動通知：站內通知＋Email（SRD AFR-01、NFR-07）
// - 站內通知與 Email 待寄紀錄在修改活動的同一個資料庫交易內寫入：
//   活動修改成功就一定有通知與待寄信件，修改失敗就都不會留下。
// - 通知正式報名（registered）與候補（waitlisted）者；已取消報名者不通知。
// - Email 在交易提交後才寄出（MAIL_TRANSPORT=smtp 實際寄出；console 只記錄為 logged，不算已寄出）；
//   寄送失敗不影響已保存的修改，改以退避時間自動重試，
//   超過上限標為 failed，活動負責人可查看錯誤狀態並手動重試（NFR-07）。
// - 使用者只能讀取、標記自己的通知。
const { Pool } = require('pg');
const { createMailer } = require('./mail-adapter');

const pool = new Pool({
  connectionTimeoutMillis: 5000
});

// 記憶體儲存庫（測試環境或 USE_MOCK_DB=true 時使用）
const mockNotifications = [];
const mockNotificationEmails = [];

// Email 重試：第 n 次失敗後等待 RETRY_DELAYS_MINUTES[n-1] 分鐘；達 MAX_EMAIL_ATTEMPTS 次仍失敗即標為 failed
const MAX_EMAIL_ATTEMPTS = 5;
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60];
// 認領信件時先把下次嘗試時間往後推（租約）；伺服器中途停止時，租約到期後會再被撿起重寄
const CLAIM_LEASE_MINUTES = 5;
const EMAIL_BATCH_SIZE = 100;

let mailer = null;
function getMailer() {
  return mailer || (mailer = createMailer(process.env));
}
// 測試用：替換寄信函式；傳 null 恢復預設
function setMailer(fn) {
  mailer = fn;
}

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
  // 用 h23 而非 hour12: false：部分 ICU 版本會把午夜顯示成 24:00
  hourCycle: 'h23'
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

// 自行組出「YYYY/MM/DD HH:mm」：不同 Node／ICU 版本在日期與時間之間可能插入不同的空白字元
// （例如 Node 22 為 U+2009），直接使用 format() 會讓通知內容隨執行環境而不同
function formatTaipeiTime(value) {
  const part = Object.fromEntries(taipeiTime.formatToParts(new Date(value)).map(p => [p.type, p.value]));
  return `${part.year}/${part.month}/${part.day} ${part.hour}:${part.minute}`;
}

function display(value, isTime) {
  return isTime ? formatTaipeiTime(value) : String(value);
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
 * 活動下架通知。下架只是暫停公開，不是取消活動，也不變更任何人的報名狀態；
 * 同時修改的核心資訊一併列在同一則通知內，不另發異動通知。
 */
function buildEventUnpublishedNotice(before, changes) {
  const lines = changes.map(change => `${change.label}：${change.from} → ${change.to}`);
  return {
    type: 'event_unpublished',
    title: `活動下架：${before.title}`.slice(0, 200),
    message: [
      `你報名的活動「${before.title}」已由主辦者下架，暫時不會出現在活動列表與搜尋結果。`,
      '下架不代表活動取消，你的報名或候補紀錄維持不變；如有後續安排，主辦者會再通知。',
      ...(lines.length ? ['同時更新的資訊：', ...lines] : [])
    ].join('\n')
  };
}

/**
 * 依修改前後的公開狀態與核心欄位，決定是否發送 AFR-01 通知（小組決策）：
 * - 未公開 → 未公開：不通知（未發布活動的編輯）
 * - 未公開 → 公開：首次發布或重新發布，不屬於 AFR-01 異動，不通知
 * - 公開 → 公開：名稱、開始／結束時間、地點有實際變更才通知（同一時間點換時區寫法不算）
 * - 公開 → 未公開：發送下架通知；同時修改核心資訊時只發這一則
 * 說明、分類、報名期間、名額等其他欄位不觸發通知。
 * @returns {{changes: object[], notice: object|null}}
 */
function planEventNotice(before, after) {
  const changes = describeEventChanges(before, after);
  if (before.is_published !== true) return { changes, notice: null };
  if (after.is_published !== true) return { changes, notice: buildEventUnpublishedNotice(before, changes) };
  return { changes, notice: changes.length ? buildEventUpdateNotice(before, changes) : null };
}

// 會收到異動通知的報名狀態
const NOTIFY_STATUSES = ['registered', 'waitlisted'];

/**
 * 在呼叫端的交易內，為活動的每位正式與候補報名者新增一則站內通知，並排入一封待寄 Email。
 * @param {{query: Function}} client 已 BEGIN 的資料庫連線
 * @returns {Promise<number>} 通知人數
 */
async function notifyRegistrants(client, eventId, notice) {
  const result = await client.query(
    `WITH inserted AS (
       INSERT INTO notifications (user_id, event_id, type, title, message)
       SELECT DISTINCT r.user_id, r.event_id, $2, $3, $4
       FROM registrations AS r
       WHERE r.event_id = $1 AND r.status IN ('registered', 'waitlisted')
       RETURNING id
     )
     INSERT INTO notification_emails (notification_id)
     SELECT id FROM inserted
     RETURNING notification_id`,
    [eventId, notice.type, notice.title, notice.message]
  );
  return result.rowCount ?? result.rows.length;
}

const nextId = list => list.reduce((max, item) => Math.max(max, item.id), 0) + 1;

/**
 * 記憶體版本：供 USE_MOCK_DB 測試使用。registrations 由呼叫端傳入，避免模組循環相依。
 */
function notifyRegistrantsMock(registrations, eventId, notice) {
  const userIds = [...new Set(registrations
    .filter(item => item.event_id === eventId && NOTIFY_STATUSES.includes(item.status))
    .map(item => item.user_id))];
  const now = new Date().toISOString();
  for (const userId of userIds) {
    const notification = {
      id: nextId(mockNotifications),
      user_id: userId,
      event_id: eventId,
      ...notice,
      created_at: now,
      read_at: null
    };
    mockNotifications.push(notification);
    mockNotificationEmails.push({
      id: nextId(mockNotificationEmails),
      notification_id: notification.id,
      status: 'pending',
      attempts: 0,
      last_error: null,
      next_attempt_at: now,
      sent_at: null,
      created_at: now
    });
  }
  return userIds.length;
}

// ==========================================
// Email 寄送與重試（AFR-01、NFR-07）
// ==========================================

function appUrl() {
  return (process.env.PUBLIC_APP_URL || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/+$/, '');
}

function buildEmail(item) {
  return {
    to: item.email,
    subject: `【海大活動報名系統】${item.title}`,
    text: [
      `${item.name || ''} 您好：`,
      item.message,
      '',
      '詳細內容請登入系統查看「我的通知」：',
      `${appUrl()}/notifications.html`
    ].join('\n')
  };
}

function retryDelayMinutes(attempts) {
  return RETRY_DELAYS_MINUTES[Math.min(attempts, RETRY_DELAYS_MINUTES.length) - 1];
}

function errorText(error) {
  return String(error?.message || error || '寄送失敗').slice(0, 500);
}

// 逐封寄送並回報結果；任何一封失敗都不會中斷其他信件
// 寄送結果：sent＝經 SMTP 實際寄出；logged＝開發模式（MAIL_TRANSPORT=console）只印在主控台、未實際寄出
const emptySummary = count => ({ attempted: count, sent: 0, logged: 0, retrying: 0, failed: 0 });

async function sendClaimed(claimed, onSent, onFailed) {
  const summary = emptySummary(claimed.length);
  for (const item of claimed) {
    const startedAt = Date.now();
    let outcome;
    try {
      const delivery = await getMailer()(buildEmail(item));
      outcome = delivery === 'console' ? 'logged' : 'sent';
    } catch (error) {
      const final = item.attempts >= MAX_EMAIL_ATTEMPTS;
      console.error(`異動通知 Email 寄送失敗（通知編號 ${item.notification_id}，第 ${item.attempts} 次，`
        + `耗時 ${Date.now() - startedAt} ms）：`, errorText(error));
      try {
        await onFailed(item, error, final);
      } catch (recordError) {
        // 記錄失敗也不丟出：租約到期後會自動重新嘗試
        console.error('記錄 Email 寄送失敗時發生錯誤：', recordError.message);
      }
      summary[final ? 'failed' : 'retrying'] += 1;
      continue;
    }
    try {
      await onSent(item, outcome);
    } catch (recordError) {
      // 信已寄出但狀態未寫入：租約到期後可能重寄一次，寧可重複也不漏寄
      console.error('記錄 Email 已寄出時發生錯誤：', recordError.message);
    }
    summary[outcome] += 1;
  }
  return summary;
}

/**
 * 寄出到期的待寄 Email（可只處理單一活動）。不會丟出錯誤：
 * 資料庫或寄信發生問題時只記錄，回傳本次結果，未寄出的信件稍後由重試排程處理。
 * @returns {Promise<{attempted:number,sent:number,logged:number,retrying:number,failed:number,error?:string}>}
 */
async function deliverPendingEmails(customPool = null, { eventId = null, limit = EMAIL_BATCH_SIZE } = {}) {
  const activePool = customPool || pool;
  try {
    if (isMock(activePool)) return await deliverPendingEmailsMock(eventId, limit);

    // 以 SKIP LOCKED 認領信件，多個重試排程同時執行也不會重複寄送
    const claimed = await activePool.query(
      `WITH due AS (
         SELECT e.id
         FROM notification_emails AS e
         JOIN notifications AS n ON n.id = e.notification_id
         WHERE e.status = 'pending' AND e.next_attempt_at <= NOW()
           AND ($2::int IS NULL OR n.event_id = $2)
         ORDER BY e.next_attempt_at, e.id
         LIMIT $1
         FOR UPDATE OF e SKIP LOCKED
       )
       UPDATE notification_emails AS e
       SET attempts = e.attempts + 1,
           next_attempt_at = NOW() + make_interval(mins => $3)
       FROM due, notifications AS n, users AS u
       WHERE e.id = due.id AND n.id = e.notification_id AND u.id = n.user_id
       RETURNING e.id, e.notification_id, e.attempts, u.email, u.name, n.title, n.message`,
      [limit, eventId, CLAIM_LEASE_MINUTES]
    );

    return await sendClaimed(
      claimed.rows,
      (item, outcome) => activePool.query(
        `UPDATE notification_emails
         SET status = $2, sent_at = NOW(), last_error = NULL
         WHERE id = $1`,
        [item.id, outcome]
      ),
      (item, error, final) => activePool.query(
        `UPDATE notification_emails
         SET status = $2, last_error = $3,
             next_attempt_at = NOW() + make_interval(mins => $4)
         WHERE id = $1`,
        [item.id, final ? 'failed' : 'pending', errorText(error), final ? 0 : retryDelayMinutes(item.attempts)]
      )
    );
  } catch (error) {
    console.error('處理待寄 Email 失敗：', error.message);
    return { ...emptySummary(0), error: '暫時無法寄送 Email，系統會稍後重試' };
  }
}

async function deliverPendingEmailsMock(eventId, limit) {
  const { mockUsers } = require('./registration-service');
  const now = Date.now();
  const claimed = [];
  for (const email of mockNotificationEmails) {
    if (claimed.length >= limit) break;
    const notification = mockNotifications.find(n => n.id === email.notification_id);
    if (!notification || email.status !== 'pending' || Date.parse(email.next_attempt_at) > now) continue;
    if (eventId !== null && notification.event_id !== eventId) continue;
    email.attempts += 1;
    email.next_attempt_at = new Date(now + CLAIM_LEASE_MINUTES * 60000).toISOString();
    const user = mockUsers.find(u => u.id === notification.user_id);
    claimed.push({
      row: email, id: email.id, notification_id: email.notification_id, attempts: email.attempts,
      email: user?.email, name: user?.name, title: notification.title, message: notification.message
    });
  }
  return sendClaimed(
    claimed,
    (item, outcome) => Object.assign(item.row, { status: outcome, sent_at: new Date().toISOString(), last_error: null }),
    (item, error, final) => Object.assign(item.row, {
      status: final ? 'failed' : 'pending',
      last_error: errorText(error),
      next_attempt_at: new Date(Date.now() + (final ? 0 : retryDelayMinutes(item.attempts)) * 60000).toISOString()
    })
  );
}

/**
 * 活動的異動通知 Email 狀態（供活動負責人查看；權限由呼叫端檢查）。
 * 失敗清單只列出姓名、嘗試次數與錯誤原因，不回傳 Email 位址。
 */
async function getEventEmailStatus(eventId, customPool = null) {
  const safeEventId = positiveInteger(eventId, '活動編號');
  const activePool = customPool || pool;

  if (isMock(activePool)) {
    const { mockUsers } = require('./registration-service');
    const rows = mockNotificationEmails
      .map(email => ({ email, notification: mockNotifications.find(n => n.id === email.notification_id) }))
      .filter(({ notification }) => notification?.event_id === safeEventId);
    const count = status => rows.filter(({ email }) => email.status === status).length;
    return {
      pending: count('pending'),
      sent: count('sent'),
      logged: count('logged'),
      failed: count('failed'),
      failures: rows.filter(({ email }) => email.status === 'failed').map(({ email, notification }) => ({
        id: email.id,
        user_name: mockUsers.find(u => u.id === notification.user_id)?.name || null,
        attempts: email.attempts,
        last_error: email.last_error
      }))
    };
  }

  const [counts, failures] = await Promise.all([
    activePool.query(
      `SELECT e.status, COUNT(*)::int AS count
       FROM notification_emails AS e
       JOIN notifications AS n ON n.id = e.notification_id
       WHERE n.event_id = $1
       GROUP BY e.status`,
      [safeEventId]
    ),
    activePool.query(
      `SELECT e.id, u.name AS user_name, e.attempts, e.last_error
       FROM notification_emails AS e
       JOIN notifications AS n ON n.id = e.notification_id
       JOIN users AS u ON u.id = n.user_id
       WHERE n.event_id = $1 AND e.status = 'failed'
       ORDER BY e.id
       LIMIT 100`,
      [safeEventId]
    )
  ]);
  const byStatus = Object.fromEntries(counts.rows.map(row => [row.status, row.count]));
  return {
    pending: byStatus.pending || 0,
    sent: byStatus.sent || 0,
    logged: byStatus.logged || 0,
    failed: byStatus.failed || 0,
    failures: failures.rows
  };
}

/**
 * 手動重試：把活動中已標為 failed 的信件重新排入並立即寄送（權限由呼叫端檢查）。
 */
async function retryFailedEmails(eventId, customPool = null) {
  const safeEventId = positiveInteger(eventId, '活動編號');
  const activePool = customPool || pool;
  let requeued;

  if (isMock(activePool)) {
    const ids = new Set(mockNotifications.filter(n => n.event_id === safeEventId).map(n => n.id));
    const failed = mockNotificationEmails.filter(e => e.status === 'failed' && ids.has(e.notification_id));
    failed.forEach(e => Object.assign(e, { status: 'pending', attempts: 0, next_attempt_at: new Date().toISOString() }));
    requeued = failed.length;
  } else {
    const result = await activePool.query(
      `UPDATE notification_emails AS e
       SET status = 'pending', attempts = 0, next_attempt_at = NOW()
       FROM notifications AS n
       WHERE n.id = e.notification_id AND n.event_id = $1 AND e.status = 'failed'`,
      [safeEventId]
    );
    requeued = result.rowCount;
  }

  const delivery = requeued > 0 ? await deliverPendingEmails(activePool, { eventId: safeEventId }) : null;
  return { requeued, delivery, status: await getEventEmailStatus(safeEventId, activePool) };
}

/**
 * 背景重試排程：定期寄出到期的待寄信件。回傳停止函式。
 */
function startEmailRetryWorker({ intervalMs = 60000, customPool = null } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await deliverPendingEmails(customPool);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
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
  buildEventUnpublishedNotice,
  planEventNotice,
  notifyRegistrants,
  notifyRegistrantsMock,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deliverPendingEmails,
  getEventEmailStatus,
  retryFailedEmails,
  startEmailRetryWorker,
  setMailer,
  MAX_EMAIL_ATTEMPTS,
  mockNotifications,
  mockNotificationEmails
};
