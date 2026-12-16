// US-11／AFR-03 名額與候補：遞補與通知共用邏輯
// 呼叫端必須已在同一交易內以 SELECT ... FOR UPDATE 鎖定該活動列，
// 確保名額判斷、報名、取消與遞補依序進行，不會超額（NFR-05）。
const { createMailer } = require('./mail-adapter');

let mailer = null;
function getMailer() {
  return mailer || (mailer = createMailer(process.env));
}
// 測試用：替換寄信函式
function setMailer(fn) {
  mailer = fn;
}

// 依候補順序（加入時間、編號）遞補空出的名額；capacity 為 NULL（不限名額）時全部遞補。
// 活動已開始則不遞補。LIMIT NULL 等同不限筆數。
const PROMOTE_SQL = `
  WITH ev AS (
    SELECT capacity, starts_at FROM events WHERE id = $1
  ), slots AS (
    SELECT CASE WHEN ev.capacity IS NULL THEN NULL
                ELSE GREATEST(ev.capacity - (
                  SELECT count(*) FROM registrations
                  WHERE event_id = $1 AND status = 'registered'), 0)
           END AS n
    FROM ev
    WHERE ev.starts_at > now()
  ), next_in_line AS (
    SELECT id FROM registrations
    WHERE event_id = $1 AND status = 'waitlisted' AND EXISTS (SELECT 1 FROM slots)
    ORDER BY registered_at ASC, id ASC
    LIMIT (SELECT n FROM slots)
    FOR UPDATE
  )
  UPDATE registrations AS r
  SET status = 'registered', promoted_at = clock_timestamp()
  FROM next_in_line
  WHERE r.id = next_in_line.id
  RETURNING r.id`;

/**
 * 在呼叫端的交易內遞補候補者，回傳通知所需資料（交易提交後再寄信）。
 */
async function promoteWaitlisted(client, eventId) {
  const promoted = await client.query(PROMOTE_SQL, [eventId]);
  if (!promoted.rowCount) return [];
  const info = await client.query(
    `SELECT r.id AS registration_id, r.user_id, u.email, u.name,
            e.id AS event_id, e.title, e.location, e.starts_at
     FROM registrations AS r
     JOIN users AS u ON u.id = r.user_id
     JOIN events AS e ON e.id = r.event_id
     WHERE r.id = ANY($1::int[])
     ORDER BY r.promoted_at ASC, r.id ASC`,
    [promoted.rows.map(row => row.id)]
  );
  return info.rows;
}

function byWaitlistOrder(a, b) {
  return new Date(a.registered_at) - new Date(b.registered_at) || a.id - b.id;
}

/**
 * 模擬資料版遞補（USE_MOCK_DB=true）
 */
function promoteMockWaitlisted(event, registrations, users) {
  if (!event || new Date(event.starts_at).getTime() <= Date.now()) return [];
  const capacity = event.capacity ?? null;
  const promoted = [];
  const waiting = registrations
    .filter(r => r.event_id === event.id && r.status === 'waitlisted')
    .sort(byWaitlistOrder);
  for (const registration of waiting) {
    const registered = registrations.filter(r => r.event_id === event.id && r.status === 'registered').length;
    if (capacity !== null && registered >= capacity) break;
    registration.status = 'registered';
    registration.promoted_at = new Date().toISOString();
    const user = users.find(u => u.id === registration.user_id);
    promoted.push({
      registration_id: registration.id, user_id: registration.user_id,
      email: user?.email, name: user?.name,
      event_id: event.id, title: event.title, location: event.location, starts_at: event.starts_at
    });
  }
  return promoted;
}

function mockWaitlistPosition(registrations, registration) {
  if (registration.status !== 'waitlisted') return null;
  return registrations
    .filter(r => r.event_id === registration.event_id && r.status === 'waitlisted')
    .sort(byWaitlistOrder)
    .findIndex(r => r.id === registration.id) + 1;
}

const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
});

/**
 * 通知遞補成功的使用者（AFR-03）。在交易提交後呼叫；
 * 寄送失敗只記錄，不影響已保存的遞補結果（NFR-07）。
 */
async function notifyPromotions(promotions) {
  const appUrl = (process.env.PUBLIC_APP_URL || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/+$/, '');
  for (const item of promotions) {
    if (!item.email) continue;
    try {
      await getMailer()({
        to: item.email,
        subject: `【海大活動報名系統】候補遞補成功：${item.title}`,
        text: [
          `${item.name || ''} 您好：`,
          `您在「${item.title}」的候補已遞補為正式報名。`,
          `活動時間：${timeFormat.format(new Date(item.starts_at))}（臺北時間）`,
          `活動地點：${item.location}`,
          '若無法參加，請登入系統取消報名，名額將讓給下一位候補者。',
          `${appUrl}/index.html`
        ].join('\n')
      });
    } catch (error) {
      console.error(`候補遞補通知寄送失敗（報名編號 ${item.registration_id}）：`, error.message);
    }
  }
}

module.exports = {
  promoteWaitlisted,
  promoteMockWaitlisted,
  mockWaitlistPosition,
  notifyPromotions,
  setMailer,
  PROMOTE_SQL
};
