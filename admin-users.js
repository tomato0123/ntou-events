// UI-07 使用者權限管理
// 對應：SRD UI-07 / US-06 / BFR-05 / NFR-04 / NFR-08
// API：GET /api/admin/users、PATCH /api/admin/users/{id}/role、GET /api/admin/role-changes
// 實際權限一律由後端以資料庫目前角色驗證；前端只做畫面切換與提示。

const API_BASE = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';
const ROLE_LABELS = { user: '一般使用者', event_manager: '活動管理者', admin: '系統管理員' };
const IDENTITY_LABELS = { student: '學生', teacher: '教師', staff: '行政人員' };
const timeFormat = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
});

const $ = selector => document.querySelector(selector);
const loginPanel = $('#login-panel');
const adminPanel = $('#admin-panel');
const searchInput = $('#user-search');
const resultsBody = $('#results-body');
const confirmDialog = $('#confirm-dialog');

let lastQuery = '';

/* ---------- 登入狀態（共用 NtouSession，只保存 Token） ---------- */
// 從 Token 解出姓名與角色只用於畫面顯示。
function decodeTokenUser(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(Array.from(atob(payload), c => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''));
    const { id, name, email, role } = JSON.parse(json);
    return { id, name, email, role };
  } catch {
    return null;
  }
}

function currentSession() {
  const token = window.NtouSession?.getToken() || '';
  const user = token ? decodeTokenUser(token) : null;
  return token && user ? { token, user } : null;
}

function setStatus(node, type, message) {
  node.textContent = message || '';
  if (type && message) node.dataset.type = type; else delete node.dataset.type;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- API ---------- */
async function api(path, options = {}) {
  const session = currentSession();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (session) headers.Authorization = `Bearer ${session.token}`;
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...options, headers, cache: 'no-store' });
  } catch {
    throw new Error('無法連線到後端服務，請確認後端已啟動。');
  }
  let body = null;
  try { body = await response.json(); } catch { /* 非 JSON 回應 */ }
  if (!response.ok) {
    const error = new Error(body?.error || `操作失敗（HTTP ${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return body;
}

// 401：登入失效；403：目前角色已不是系統管理員。兩者都回到登入區並說明原因。
function handleAuthError(error) {
  if (error.status === 401) {
    window.NtouSession?.clear();
    showView('登入已失效，請重新登入。');
    return true;
  }
  if (error.status === 403) {
    showView('目前帳號沒有系統管理員權限，無法管理使用者權限。');
    return true;
  }
  return false;
}

/* ---------- 畫面切換 ---------- */
// 目前角色向後端查詢（GET /users/me），不使用 Token 內可能已過期的角色；
// 例如剛被授予系統管理員的帳號，不需重新登入即可使用本頁。
let viewGeneration = 0;
async function fetchCurrentUser() {
  if (!currentSession()) return null;
  try {
    return await api('/users/me');
  } catch (error) {
    if (error.status === 401) {
      window.NtouSession?.clear();
      return null;
    }
    throw error;
  }
}

async function showView(loginMessage = '') {
  const generation = ++viewGeneration;
  let user = null;
  let failed = false;
  if (!loginMessage) {
    try { user = await fetchCurrentUser(); } catch { failed = true; }
  }
  if (generation !== viewGeneration) return;

  const isAdmin = user?.role === 'admin';
  loginPanel.hidden = isAdmin;
  adminPanel.hidden = !isAdmin;

  if (!isAdmin) {
    const message = loginMessage || (failed
      ? '暫時無法確認登入狀態，請確認後端已啟動後重新整理。'
      : user
        ? `目前登入的帳號（${user.name || user.email}）為${ROLE_LABELS[user.role] || '一般使用者'}，僅系統管理員可使用此頁面。`
        : '尚未登入。');
    setStatus($('#login-status'), user || loginMessage || failed ? 'error' : 'info', message);
    return;
  }

  $('#account-info').textContent = `目前登入：${user.name || user.email}（系統管理員）`;
  searchUsers(searchInput.value.trim());
  loadRoleChanges();
}

// 其他頁面（例如 US-02 登入頁）更新登入狀態時重新判斷
window.addEventListener('ntou:session-change', () => showView());

$('#logout').addEventListener('click', () => {
  window.NtouSession?.clear();
  setStatus($('#action-status'), '', '');
  showView();
});

/* ---------- 帳號查詢 ---------- */
async function searchUsers(query) {
  lastQuery = query;
  const message = $('#results-message');
  const region = $('#results-region');
  region.setAttribute('aria-busy', 'true');
  $('#retry-search').hidden = true;
  setStatus(message, '', '載入中…');
  try {
    const params = new URLSearchParams();
    if (query) params.set('search', query);
    const result = await api(`/admin/users${params.toString() ? `?${params}` : ''}`);
    renderUsers(result.data || [], result.has_more === true, query);
  } catch (error) {
    if (handleAuthError(error)) return;
    $('#results-wrap').hidden = true;
    $('#result-count').textContent = '';
    setStatus(message, 'error', `查詢失敗：${error.message}`);
    $('#retry-search').hidden = false;
  } finally {
    region.setAttribute('aria-busy', 'false');
  }
}

function renderUsers(users, hasMore, query) {
  const message = $('#results-message');
  $('#result-count').textContent = users.length
    ? `共 ${users.length} 位${hasMore ? '（僅顯示前 50 位）' : ''}${query ? ` · 搜尋「${query}」` : ''}`
    : '';
  if (!users.length) {
    $('#results-wrap').hidden = true;
    setStatus(message, '', query ? `找不到符合「${query}」的帳號。` : '目前沒有使用者帳號。');
    return;
  }
  setStatus(message, '', hasMore ? '結果超過 50 位，請輸入更精確的姓名或 Email。' : '');
  resultsBody.replaceChildren(...users.map(userRow));
  $('#results-wrap').hidden = false;
}

function roleBadge(role) {
  const badge = element('span', 'role-badge', ROLE_LABELS[role] || role);
  badge.dataset.role = role;
  return badge;
}

function userRow(user) {
  const row = element('tr');
  row.dataset.userId = String(user.id);
  const roleCell = element('td');
  roleCell.append(roleBadge(user.role));
  const actionCell = element('td');
  actionCell.append(actionControl(user));
  row.append(
    element('td', '', String(user.id)),
    element('td', '', user.name || '（未填寫）'),
    element('td', 'cell-email', user.email || '—'),
    element('td', '', IDENTITY_LABELS[user.campus_identity] || '—'),
    roleCell,
    actionCell
  );
  return row;
}

function actionControl(user) {
  if (user.role === 'admin') return element('span', 'muted-note', '不可變更');
  const grant = user.role !== 'event_manager';
  const button = element('button', `button button-small ${grant ? '' : 'button-outline button-danger'}`.trim(),
    grant ? '授予權限' : '撤銷權限');
  button.type = 'button';
  button.setAttribute('aria-label', `${grant ? '授予' : '撤銷'} ${user.name || user.email} 的活動管理者權限`);
  button.addEventListener('click', () => changeRole(user, grant ? 'event_manager' : 'user', button));
  return button;
}

/* ---------- 授予／撤銷 ---------- */
function confirmChange(user, role) {
  const name = user.name || user.email;
  $('#confirm-title').textContent = role === 'event_manager' ? '授予活動管理者權限' : '撤銷活動管理者權限';
  $('#confirm-message').textContent = role === 'event_manager'
    ? `確定要讓「${name}」成為活動管理者嗎？授予後對方可建立活動並管理自己負責活動的報名名單。`
    : `確定要撤銷「${name}」的活動管理者權限嗎？撤銷後對方立即無法建立或管理活動，已建立的活動負責人不會改變。`;
  $('#confirm-ok').textContent = role === 'event_manager' ? '確認授予' : '確認撤銷';
  return new Promise(resolve => {
    confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'ok'), { once: true });
    confirmDialog.returnValue = 'cancel';
    confirmDialog.showModal();
  });
}

async function changeRole(user, role, button) {
  if (!(await confirmChange(user, role))) {
    button.focus();
    return;
  }
  const status = $('#action-status');
  button.disabled = true;
  setStatus(status, 'loading', '處理中…');
  try {
    const result = await api(`/admin/users/${encodeURIComponent(user.id)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role })
    });
    const updated = { ...user, ...result.data };
    const row = resultsBody.querySelector(`tr[data-user-id="${CSS.escape(String(user.id))}"]`);
    row?.replaceWith(userRow(updated));
    setStatus(status, 'success', `${result.message}：${updated.name || updated.email}（目前權限：${ROLE_LABELS[updated.role]}）`);
    resultsBody.querySelector(`tr[data-user-id="${CSS.escape(String(user.id))}"] button`)?.focus();
    loadRoleChanges();
  } catch (error) {
    if (handleAuthError(error)) return;
    button.disabled = false;
    setStatus(status, 'error', `操作失敗：${error.message}`);
    // 404 表示帳號不存在或為系統管理員，重新整理清單以顯示最新狀態
    if (error.status === 404) searchUsers(lastQuery);
  }
}

/* ---------- 權限異動紀錄 ---------- */
function personLabel(person) {
  return person?.name || person?.email || `#${person?.id}`;
}

async function loadRoleChanges() {
  const message = $('#log-message');
  const list = $('#log-list');
  setStatus(message, '', '載入中…');
  try {
    const result = await api('/admin/role-changes');
    const logs = result.data || [];
    if (!logs.length) {
      list.replaceChildren();
      setStatus(message, '', '目前沒有權限異動紀錄。');
      return;
    }
    setStatus(message, '', '');
    list.replaceChildren(...logs.map(log => {
      const item = element('li');
      const time = element('time', 'log-time', timeFormat.format(new Date(log.changed_at)));
      time.dateTime = log.changed_at;
      item.append(time, element('span', '',
        `${personLabel(log.operator)} 將 ${personLabel(log.target)} 由「${ROLE_LABELS[log.old_role] || log.old_role}」改為「${ROLE_LABELS[log.new_role] || log.new_role}」`));
      return item;
    }));
  } catch (error) {
    if (handleAuthError(error)) return;
    setStatus(message, 'error', `紀錄載入失敗：${error.message}`);
  }
}

$('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  setStatus($('#action-status'), '', '');
  searchUsers(searchInput.value.trim());
});
$('#retry-search').addEventListener('click', () => searchUsers(lastQuery));
$('#refresh-log').addEventListener('click', loadRoleChanges);

showView();
