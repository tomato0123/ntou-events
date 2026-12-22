const express = require('express');
const cors = require('cors');
const path = require('node:path');
const { formatPublicCalendar } = require('./calendar');
const {
  CATEGORIES,
  createEvent,
  updateEvent,
  getAllEvents,
  getEventById,
  getManagedEventById
} = require('./event-service');
const {
  authenticateToken,
  requireJwtSecret
} = require('./auth-middleware');
const {
  registerForEvent,
  cancelMyRegistration,
  getCurrentUser,
  getMyRegistrations,
  getEventRegistrations,
  getManagedEvents,
  setRegistrationAttendance,
  listAttendanceChanges
} = require('./registration-service');
const {
  setEventManagerPermission,
  searchUsers,
  listRoleChanges
} = require('./user-role-service');
const {
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  getEventEmailStatus,
  retryFailedEmails,
  startEmailRetryWorker
} = require('./notification-service');
const { checkMailConfig } = require('./mail-adapter');
const {
  register: registerAccount,
  login: loginAccount,
  verifyEmail,
  resendVerification,
  getMe,
  updateMe
} = require('./auth-service');

const app = express();

// 允許跨來源請求與 JSON 解析
app.use(cors());
app.use(express.json());

// 僅提供明確列出的前端檔案，不公開專案根目錄或 server/.env。
for (const file of ['index.html', 'styles.css', 'app.js', 'manager.html', 'manager.css',
  'my-activities.html', 'my-activities.css', 'my-activities.js',
  'manager.js', 'auth-session.js', 'event-form.html', 'event-form.css', 'event-form.js',
  'admin-users.html', 'admin-users.css', 'admin-users.js', 'login.html', 'register.html',
  'verify-email.html', 'account.css', 'account.js', 'account-nav.js', 'event-detail.html',
  'event-detail.css', 'event-detail.js', 'notifications.html', 'notifications.css', 'notifications.js',
  'calendar-link.js']) {
  app.get(file === 'index.html' ? ['/', '/index.html'] : `/${file}`, (req, res) => {
    res.sendFile(file, { root: path.join(__dirname, '..') });
  });
}
// 後端自行提供網頁時永遠使用同源，支援自訂 PORT 與反向代理。
app.get('/api-config.js', (req, res) => {
  res.type('js').send('window.NtouConfig = Object.freeze({ apiBase: "/api" });');
});

// 健康檢查端點
app.get('/api/health', (req, res) => {
  res.json({ message: '後端運作正常' });
});

// ==========================================
// 1. 身分驗證 (Auth)
// ==========================================

// US-02 帳號路由：統一錯誤格式，5xx 不暴露內部訊息
function authRoute(handler, successStatus, failureMessage) {
  return async (req, res) => {
    try {
      const body = await handler(req);
      res.set('Cache-Control', 'no-store').status(successStatus).json(body);
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500 && !error.statusCode) console.error(`${failureMessage}：`, error.message);
      if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
      res.set('Cache-Control', 'no-store').status(status).json({
        error: status >= 500 && !error.statusCode ? failureMessage : error.message
      });
    }
  };
}

// 1.1 使用者註冊（role 固定為 user；須使用校園 Email；寄送驗證信）
app.post('/api/auth/register', authRoute(async req => {
  const result = await registerAccount(req.body || {});
  const messages = {
    sent: `帳號已建立！驗證信已寄到 ${result.user.email}，請開啟信中的連結完成驗證，再登入報名活動。`,
    console: '帳號已建立。開發模式，請到後端主控台查看驗證連結。',
    failed: '帳號已建立，但驗證信寄送失敗。請稍後到「重新寄送驗證信」再試一次。'
  };
  return {
    message: messages[result.verification_email.status],
    data: result.user,
    verification_email: result.verification_email
  };
}, 201, '註冊失敗'));

// 1.2 使用者登入（查詢 users 並驗證 scrypt 密碼雜湊）
app.post('/api/auth/login', authRoute(async req => {
  const result = await loginAccount(req.body || {});
  return { message: '登入成功', token: result.token, user: result.user };
}, 200, '登入失敗'));

// 校園 Email 驗證與重寄驗證信（US-02）
app.post('/api/auth/verify-email', authRoute(req => verifyEmail(req.body?.token), 200, '驗證失敗'));
app.post('/api/auth/resend-verification',
  authRoute(req => resendVerification(req.body || {}), 202, '重寄驗證信失敗'));

// 1.3 取得當前登入者個人資料（不回傳 password_hash）
app.get('/api/users/me', authenticateToken, authRoute(req => getMe(req.user), 200, '取得個人資料失敗'));

// 1.4 更新當前登入者個人資料（不可變更 id、role、email）
app.patch('/api/users/me', authenticateToken, authRoute(async req => ({
  message: '個人資料更新成功',
  data: await updateMe(req.user, req.body)
}), 200, '更新個人資料失敗'));

function createSetEventManagerPermissionHandler(
  setPermission = setEventManagerPermission
) {
  return async (req, res) => {
    try {
      // 操作者取自已通過目前角色查核的管理員，用於權限異動紀錄（NFR-08）
      const operator = req.currentUser?.id ?? req.user?.id;
      const data = await setPermission(req.params.id, req.body?.role, undefined, operator);
      let message = data.role === 'event_manager'
        ? '已授予活動管理者權限'
        : '已撤銷活動管理者權限';
      if (data.previous_role && data.previous_role === data.role) {
        message = data.role === 'event_manager'
          ? '該使用者已是活動管理者，權限未變更'
          : '該使用者已是一般使用者，權限未變更';
      }
      res.json({ message, data });
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error('變更活動管理者權限失敗：', error.message);
      res.status(status).json({
        error: status >= 500 ? '變更活動管理者權限失敗' : error.message
      });
    }
  };
}

// 系統管理功能：以資料庫目前角色確認為 admin，不信任可能已過期的 JWT role（NFR-04）
async function requireCurrentAdmin(req, res, next) {
  try {
    const currentUser = await getCurrentUser(req.user);
    if (currentUser.role !== 'admin') {
      return res.status(403).json({ error: '權限不足，僅系統管理員可管理使用者權限' });
    }
    req.currentUser = currentUser;
    next();
  } catch (error) {
    const status = error.statusCode || 500;
    if (status >= 500) console.error('查核系統管理員權限失敗：', error.message);
    res.status(status).json({ error: status >= 500 ? '查核權限失敗' : error.message });
  }
}

function adminRoute(handler, failureMessage) {
  return async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error(`${failureMessage}：`, error.message);
      res.status(status).json({ error: status >= 500 ? failureMessage : error.message });
    }
  };
}

// 1.3 授予或撤銷活動管理者權限 (US-06、UI-07，僅系統管理員)
app.patch(
  '/api/admin/users/:id/role',
  privateResponse,
  authenticateToken,
  requireCurrentAdmin,
  createSetEventManagerPermissionHandler()
);

// 1.4 使用者帳號查詢 (BFR-05、UI-07，僅系統管理員)
app.get(
  '/api/admin/users',
  privateResponse,
  authenticateToken,
  requireCurrentAdmin,
  adminRoute(req => searchUsers(req.query.search), '查詢使用者失敗')
);

// 1.5 最近的權限異動紀錄 (NFR-08，僅系統管理員)
app.get(
  '/api/admin/role-changes',
  privateResponse,
  authenticateToken,
  requireCurrentAdmin,
  adminRoute(() => listRoleChanges(), '查詢權限異動紀錄失敗')
);

// ==========================================
// 2. 活動模組 (Events)
// ==========================================

// US-12：訂閱端可定期取得最新的公開活動。
app.get('/api/calendar.ics', async (req, res) => {
  try {
    const events = await getAllEvents();
    res.set('Cache-Control', 'no-cache')
      .type('text/calendar')
      .send(formatPublicCalendar(events));
  } catch (error) {
    console.error('取得公開行事曆失敗：', error.message);
    res.set('Cache-Control', 'no-store').status(error.statusCode === 503 ? 503 : 500)
      .json({ error: '取得公開行事曆失敗' });
  }
});

function readEventId(value) {
  const id = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

app.get('/api/categories', (req, res) => res.json({ data: CATEGORIES }));

// 2.1 取得已公開活動列表
app.get('/api/events', async (req, res) => {
  try {
    const events = await getAllEvents(req.query.search, null, req.query.category);
    res.json({ data: events });
  } catch (error) {
    const status = error.statusCode || 500;
    if (status >= 500) console.error('查詢活動失敗：', error.message);
    res.status(status).json({
      error: status >= 500 ? '查詢活動失敗' : error.message,
      ...(error.fields && { fields: error.fields })
    });
  }
});

// 2.2 取得單一活動詳細資訊 (公開 Public)
app.get('/api/events/:id', async (req, res) => {
  try {
    const eventId = readEventId(req.params.id);
    if (!eventId) {
      return res.status(400).json({ error: '活動編號必須為正整數' });
    }

    const event = await getEventById(eventId);
    if (!event) {
      return res.status(404).json({ error: '找不到該活動' });
    }

    res.json(event);
  } catch (error) {
    const status = error.statusCode || 500;
    if (status >= 500) console.error('取得活動詳細資訊失敗：', error.message);
    res.status(status).json({ error: status >= 500 ? '取得活動失敗' : error.message });
  }
});

// 2.3 新增活動 (US-07: 需登入且 role 為 admin 或 event_manager)
app.post(
  '/api/events',
  authenticateToken,
  async (req, res) => {
    try {
      // 權限以資料庫目前角色為準，不信任可能已過期的 JWT role。
      const currentUser = await getCurrentUser(req.user);
      const newEvent = await createEvent(req.body, currentUser);
      res.status(201).json({
        message: '活動建立成功',
        data: newEvent
      });
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error('建立活動失敗：', error.message);
      res.status(status).json({
        error: status >= 500 ? '建立活動失敗' : error.message,
        ...(error.fields && { fields: error.fields })
      });
    }
  }
);

// 2.4 修改活動資訊 (UI-05: 需登入且目前角色為 admin 或 event_manager)
app.put(
  '/api/events/:id',
  authenticateToken,
  async (req, res) => {
    try {
      // 與 US-08 相同的嚴格編號檢查：全為數字且在 PostgreSQL INTEGER 範圍內
      const eventId = readEventId(req.params.id);
      if (!eventId) {
        return res.status(400).json({ error: '活動編號必須為正整數' });
      }
      // 與 POST 相同：權限以資料庫目前角色為準（US-06 撤權後舊 Token 不可再修改活動）
      const currentUser = await getCurrentUser(req.user);
      const updated = await updateEvent(eventId, req.body, currentUser);
      res.json({
        message: '活動更新成功',
        data: updated
      });
    } catch (error) {
      const status = error.statusCode || 500;
      res.status(status).json({
        error: status === 500 ? '修改活動失敗' : error.message,
        ...(error.fields && { fields: error.fields })
      });
    }
  }
);

// ==========================================
// 3. 報名模組 (Registrations)
// ==========================================

// 3.2 查看自己的報名紀錄 (需登入)
app.get('/api/users/me/registrations', privateResponse, authenticateToken, async (req, res) => {
  try {
    const result = await getMyRegistrations(req.user.id);
    res.json(result);
  } catch (error) {
    console.error('查詢個人報名紀錄失敗：', error.message);
    const status = error.statusCode || 500;
    res.status(status).json({ error: status >= 500 ? '查詢個人報名紀錄失敗' : error.message });
  }
});

function createRegisterForEventHandler(register = registerForEvent) {
  return async (req, res) => {
    try {
      const data = await register(req.user.id, req.params.id);
      // US-11：名額已滿時建立候補紀錄，同樣回 201，以 status 區分
      const message = data.status === 'waitlisted'
        ? `活動名額已滿，已加入候補名單（第 ${data.waitlist_position} 順位）`
        : '報名成功';
      res.status(201).json({ message, data });
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error('活動報名失敗：', error.message);
      res.status(status).json({
        error: status >= 500 ? '活動報名失敗' : error.message
      });
    }
  };
}

function createCancelRegistrationHandler(cancel = cancelMyRegistration) {
  return async (req, res) => {
    try {
      const data = await cancel(req.user.id, req.params.id);
      res.json({ message: data.previous_status === 'waitlisted' ? '已取消候補' : '取消報名成功', data });
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error('取消報名失敗：', error.message);
      res.status(status).json({
        error: status >= 500 ? '取消報名失敗' : error.message
      });
    }
  };
}

// 3.3 登入者報名活動 (US-03)
app.post(
  '/api/events/:id/register',
  authenticateToken,
  createRegisterForEventHandler()
);

// 3.4 登入者取消本人的有效報名 (US-04)
app.delete(
  '/api/users/me/registrations/:id',
  authenticateToken,
  createCancelRegistrationHandler()
);

// ==========================================
// 4. 站內通知 (US-09)：只能讀取、標記自己的通知
// ==========================================

function notificationRoute(handler, failureMessage) {
  return async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      const status = error.statusCode || 500;
      if (status >= 500) console.error(`${failureMessage}：`, error.message);
      res.status(status).json({ error: status >= 500 ? failureMessage : error.message });
    }
  };
}

// 4.1 我的通知（由新到舊，附未讀數量）
app.get(
  '/api/users/me/notifications',
  privateResponse,
  authenticateToken,
  notificationRoute(req => listMyNotifications(req.user.id), '查詢通知失敗')
);

// 4.2 全部標為已讀（須放在 /:id/read 之前，路徑才不會被當成通知編號）
app.patch(
  '/api/users/me/notifications/read-all',
  privateResponse,
  authenticateToken,
  notificationRoute(async req => ({
    message: '已將所有通知標為已讀',
    data: await markAllNotificationsRead(req.user.id)
  }), '更新通知失敗')
);

// 4.3 單則標為已讀
app.patch(
  '/api/users/me/notifications/:id/read',
  privateResponse,
  authenticateToken,
  notificationRoute(async req => ({
    message: '通知已標為已讀',
    data: await markNotificationRead(req.user.id, req.params.id)
  }), '更新通知失敗')
);

// 3.3 管理者查看特定活動的正式與取消名單 (US-08)
function privateResponse(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

app.get('/api/manage/events', privateResponse, authenticateToken, async (req, res) => {
  try {
    res.json(await getManagedEvents(req.user));
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ error: status >= 500 ? '無法載入管理活動，請稍後再試' : error.message });
  }
});

app.get('/api/manage/events/:id', privateResponse, authenticateToken, async (req, res) => {
  const eventId = readEventId(req.params.id);
  if (!eventId) return res.status(400).json({ error: '活動編號必須為正整數' });
  try {
    const currentUser = await getCurrentUser(req.user);
    const event = await getManagedEventById(eventId, currentUser);
    if (!event) return res.status(404).json({ error: '找不到該活動' });
    res.json(event);
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ error: status >= 500 ? '無法載入活動，請稍後再試' : error.message });
  }
});

// US-09／NFR-07：活動負責人（或管理員）查看異動通知 Email 寄送狀態，並手動重試失敗的信件
async function readManagedEventId(req) {
  const eventId = readEventId(req.params.id);
  if (!eventId) throw Object.assign(new Error('活動編號必須為正整數'), { statusCode: 400 });
  const currentUser = await getCurrentUser(req.user);
  const event = await getManagedEventById(eventId, currentUser);
  if (!event) throw Object.assign(new Error('找不到該活動'), { statusCode: 404 });
  return eventId;
}

function mailDeliveryStatus(status) {
  const config = checkMailConfig();
  // Only expose readiness to the event owner. Configuration values and credentials stay on the server.
  return { ...status, mail: {
    transport: ['console', 'smtp', 'gmail'].includes(config.transport) ? config.transport : 'unavailable',
    configured: config.ok
  } };
}

app.get(
  '/api/manage/events/:id/notification-emails',
  privateResponse,
  authenticateToken,
  notificationRoute(async req => ({
    data: mailDeliveryStatus(await getEventEmailStatus(await readManagedEventId(req)))
  }), '查詢 Email 寄送狀態失敗')
);

app.post(
  '/api/manage/events/:id/notification-emails/retry',
  privateResponse,
  authenticateToken,
  notificationRoute(async req => {
    const result = await retryFailedEmails(await readManagedEventId(req));
    result.status = mailDeliveryStatus(result.status);
    return {
      message: result.requeued > 0 ? `已重新處理 ${result.requeued} 封失敗的通知信，請確認寄送狀態` : '沒有需要重試的通知信',
      data: result
    };
  }, '重試寄送 Email 失敗')
);

app.get('/api/events/:id/registrations', privateResponse, authenticateToken, async (req, res) => {
    try {
      const eventId = Number(req.params.id);
      if (!/^[0-9]+$/.test(req.params.id) || !Number.isInteger(eventId) ||
          eventId <= 0 || eventId > 2147483647) {
        return res.status(400).json({ error: '活動編號必須是有效的正整數' });
      }

      const result = await getEventRegistrations(eventId, req.user, null, req.query.status);
      res.json(result);
    } catch (error) {
      const status = error.statusCode || 500;
      res.status(status).json({ error: status >= 500 ? '查詢活動名單失敗，請稍後再試' : error.message });
    }
  }
);

// US-10：活動結束後登記，並依活動歸屬查閱出席異動。
const attendancePath = '/api/events/:id/registrations/:registrationId/attendance';
app.patch(attendancePath, privateResponse, authenticateToken, adminRoute(async req => ({
  message: '出席狀態已儲存',
  data: await setRegistrationAttendance(
    req.params.id, req.params.registrationId, req.user, req.body?.attendance_status
  )
}), '儲存出席狀態失敗，請稍後再試'));

app.get(`${attendancePath}/changes`, privateResponse, authenticateToken, adminRoute(req =>
  listAttendanceChanges(req.params.id, req.params.registrationId, req.user), '查詢出席異動紀錄失敗'));

// 全域錯誤處理 (符合統一錯誤回傳格式: { "error": "..." })
app.use((err, req, res, next) => {
  console.error('伺服器錯誤：', err);
  const status = err.statusCode || err.status || 500;
  res.status(status).json({
    error: err.message || '伺服器內部錯誤'
  });
});

const PORT = process.env.PORT || 8000;
const HOST = process.env.HOST || '127.0.0.1';

// 僅在直接透過 node index.js 啟動時才監聽 port
if (require.main === module) {
  try {
    requireJwtSecret();
  } catch (error) {
    console.error('啟動失敗：', error.message);
    process.exit(1);
  }
  if (!process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS) {
    console.warn('注意：尚未設定 ALLOWED_CAMPUS_EMAIL_DOMAINS，註冊功能將暫停（回傳 503）');
  }
  app.listen(PORT, HOST, () => {
    console.log(`後端已啟動：http://${HOST}:${PORT}`);
  });
  // 寄信設定：只檢查並提示，不中止啟動；設定錯誤時寄信會失敗並進入重試，不會假裝寄出
  const mail = checkMailConfig();
  if (!mail.ok) console.error(`Email 設定錯誤，信件將寄送失敗：${mail.errors.join('；')}`);
  else if (mail.transport === 'console') console.warn('注意：MAIL_TRANSPORT=console，Email 只會印在主控台，不會實際寄出');
  // US-09／NFR-07：每分鐘重寄到期的異動通知 Email
  startEmailRetryWorker();
}

module.exports = app;
module.exports.createRegisterForEventHandler = createRegisterForEventHandler;
module.exports.createCancelRegistrationHandler = createCancelRegistrationHandler;
module.exports.createSetEventManagerPermissionHandler =
  createSetEventManagerPermissionHandler;
