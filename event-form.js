// UI-05 活動建立與編輯
// 對應：SRD UI-05 / BFR-06 / US-07；API 2.3 POST /api/events、2.4 PUT /api/events/{id}
// 時間以 Asia/Taipei (UTC+8) 輸入與顯示，送出時帶 +08:00 時區。

// 與 UI-06 共用：api-config.js 提供 API 位址，auth-session.js 保存登入 Token
const API_BASE = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';
const MANAGER_ROLES = ['admin', 'event_manager'];
const ROLE_LABELS = { admin: '系統管理員', event_manager: '活動管理者', user: '一般使用者' };
const TIME_FIELDS = ['registration_opens_at', 'registration_closes_at', 'starts_at', 'ends_at'];
const MAX_CAPACITY = 100000; // 與後端 event-service.js 相同
const TEXT_FIELDS = [
  { name: 'title', label: '活動名稱', max: 100 },
  { name: 'description', label: '活動說明', max: 2000 },
  { name: 'organizer', label: '主辦單位', max: 100 },
  { name: 'location', label: '活動地點', max: 200 }
];
const TIME_LABELS = {
  registration_opens_at: '報名開始時間',
  registration_closes_at: '報名截止時間',
  starts_at: '活動開始時間',
  ends_at: '活動結束時間'
};

const $ = selector => document.querySelector(selector);
const loginPanel = $('#login-panel');
const editorPanel = $('#editor-panel');
const form = $('#event-form');
const picker = $('#event-picker');
const categorySelect = form.elements.category;
const submitButton = $('#submit-button');

// 目前編輯中的活動編號；null 代表建立新活動
let editingId = null;

/* ---------- 登入狀態（共用 NtouSession，只保存 Token；關閉分頁即清除） ---------- */
// 從 Token 解出姓名與角色只用於畫面顯示；實際權限一律由後端驗證。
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
function readAuth() {
  const token = window.NtouSession?.getToken() || '';
  const user = token ? decodeTokenUser(token) : null;
  return token && user ? { token, user } : null;
}
function saveAuth(auth) {
  try {
    if (auth) window.NtouSession.setToken(auth.token);
    else window.NtouSession.clear();
  } catch { /* 儲存不可用時僅本頁有效 */ }
}

function setStatus(node, type, message) {
  node.textContent = message || '';
  if (type && message) node.dataset.type = type; else delete node.dataset.type;
}

/* ---------- 時間轉換 (Asia/Taipei 固定 UTC+8，無日光節約) ---------- */
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
function localInputToIso(value) {
  // "2026-11-20T17:00" -> "2026-11-20T17:00:00+08:00"
  return value ? `${value}:00+08:00` : '';
}
function isoToLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '';
  return new Date(date.getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 16);
}

/* ---------- API ---------- */
async function api(path, options = {}) {
  const auth = readAuth();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (auth?.token) headers.Authorization = `Bearer ${auth.token}`;
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  } catch {
    throw new Error('無法連線到後端服務，請確認後端已啟動。');
  }
  let body = null;
  try { body = await response.json(); } catch { /* 非 JSON 回應 */ }
  if ((readAuth()?.token || '') !== (auth?.token || '')) {
    throw Object.assign(new Error('登入狀態已變更，請重新操作。'), { stale: true });
  }
  if (!response.ok) {
    const error = new Error(body?.error || `操作失敗（HTTP ${response.status}）`);
    error.status = response.status;
    error.fields = body?.fields;
    throw error;
  }
  return body;
}

/* ---------- 畫面切換 ---------- */
// 目前角色向後端查詢（GET /users/me），不使用 Token 內可能已過期的角色（US-06 撤權／授權立即生效）
let viewGeneration = 0;
async function showView() {
  const generation = ++viewGeneration;
  // Clear the previous account's activity immediately, before looking up the new account.
  editingId = null;
  eventGeneration += 1;
  resetEmailStatus();
  form.reset();
  editorPanel.hidden = true;
  let user = null;
  let failed = false;
  if (readAuth()) {
    try {
      user = await api('/users/me');
    } catch (error) {
      if (error.status === 401) saveAuth(null);
      else failed = true;
    }
  }
  if (generation !== viewGeneration) return;

  const isManager = Boolean(user) && MANAGER_ROLES.includes(user.role);
  loginPanel.hidden = isManager;
  editorPanel.hidden = !isManager;
  if (!isManager) {
    setStatus($('#login-status'), user || failed ? 'error' : 'info', failed
      ? '暫時無法確認登入狀態，請確認後端已啟動後重新整理。'
      : user
        ? `目前登入的帳號（${user.name || user.email}）為${ROLE_LABELS[user.role] || '一般使用者'}，沒有建立或編輯活動的權限。請改用管理者帳號登入。`
        : '尚未登入。');
  }
  if (isManager) {
    $('#account-info').textContent = `目前登入：${user.name || user.email}（${ROLE_LABELS[user.role]}）`;
    loadEventOptions();
  }
}

// 在其他頁面登入／登出（或驗證後）時重新判斷
window.addEventListener('ntou:session-change', () => showView());

$('#logout').addEventListener('click', () => {
  saveAuth(null);
  setStatus($('#login-status'), '', '');
  setStatus($('#form-status'), '', '');
  showView();
});

/* ---------- 選擇編輯活動 ---------- */
async function refreshOptions() {
  const status = $('#picker-status');
  setStatus(status, '', '載入活動清單中…');
  try {
    const result = await api('/manage/events');
    const options = (result.data || []).map(item => {
      const option = document.createElement('option');
      option.value = String(item.id);
      option.textContent = `#${item.id} ${item.title}${item.is_published ? '' : '（未公開）'}`;
      return option;
    });
    picker.replaceChildren(picker.options[0], ...options);
    setStatus(status, '', '');
  } catch (error) {
    setStatus(status, '', `活動清單載入失敗：${error.message}`);
  }
  if (editingId) picker.value = String(editingId);
}

// 進入頁面時載入清單；網址帶 ?id= 則直接進入編輯模式
async function loadEventOptions() {
  try {
    const { data } = await api('/categories');
    const selected = categorySelect.value;
    categorySelect.replaceChildren(categorySelect.options[0], ...data.map(({ value, label }) => new Option(label, value)));
    categorySelect.value = selected;
    categorySelect.disabled = false;
  } catch (error) {
    setError('category', `無法載入活動分類：${error.message}`);
  }
  await refreshOptions();
  const id = Number(new URLSearchParams(location.search).get('id'));
  if (Number.isInteger(id) && id > 0) await loadEvent(id);
}

picker.addEventListener('change', () => {
  setStatus($('#form-status'), '', '');
  if (picker.value) loadEvent(Number(picker.value)); else startCreate();
});

let eventGeneration = 0;
async function loadEvent(id) {
  const current = ++eventGeneration;
  editingId = null;
  resetEmailStatus();
  submitButton.disabled = true;
  setStatus($('#form-status'), 'loading', '載入活動資料中…');
  try {
    const item = await api(`/manage/events/${id}`);
    if (current !== eventGeneration || editorPanel.hidden) return;
    fillForm(item);
    setEditing(item.id);
    submitButton.disabled = false;
    setStatus($('#form-status'), '', '');
  } catch (error) {
    if (error.stale || current !== eventGeneration) return;
    setStatus($('#form-status'), 'error', `無法載入活動：${error.message}`);
  }
}

function fillForm(item) {
  clearErrors();
  for (const { name } of TEXT_FIELDS) form.elements[name].value = item[name] || '';
  categorySelect.value = item.category;
  for (const name of TIME_FIELDS) form.elements[name].value = isoToLocalInput(item[name]);
  form.elements.is_published.checked = item.is_published === true;
  // US-11：null 表示不限名額
  form.elements.capacity.value = item.capacity == null ? '' : String(item.capacity);
}

function setEditing(id) {
  editingId = id;
  picker.value = id ? String(id) : '';
  $('#form-title').textContent = id ? `編輯活動 #${id}` : '建立活動';
  submitButton.textContent = id ? '儲存修改' : '建立活動';
  $('#reset-button').textContent = id ? '還原為已儲存內容' : '清空表單';
  const url = new URL(location.href);
  id ? url.searchParams.set('id', id) : url.searchParams.delete('id');
  try { history.replaceState(null, '', url); } catch { /* file:// 可能不支援 */ }
  loadEmailStatus(id);
}

/* ---------- US-09／NFR-07：異動通知 Email 寄送狀態 ---------- */
const emailPanel = $('#email-status-panel');
const emailStatus = $('#email-status');
const emailRetry = $('#email-retry');
const emailRefresh = $('#email-refresh');
const emailServiceStatus = $('#email-service-status');
let emailGeneration = 0;
let emailTimer = null;

function resetEmailStatus() {
  emailGeneration += 1;
  clearTimeout(emailTimer);
  emailPanel.hidden = true;
  emailRetry.hidden = true;
  emailRetry.disabled = false;
  emailRefresh.disabled = false;
  emailServiceStatus.textContent = '';
  setStatus(emailStatus, '', '');
}

function renderEmailStatus(data) {
  const logged = data.logged || 0;
  const total = data.pending + data.sent + logged + data.failed;
  emailPanel.hidden = false;
  emailRetry.hidden = data.failed === 0;
  emailRetry.disabled = data.mail?.configured === false || data.mail?.transport === 'console';
  emailServiceStatus.textContent = data.mail?.configured === false
    ? '郵件服務尚未設定完成，請聯絡系統管理員。活動與站內通知仍會保存。'
    : data.mail?.transport === 'console'
      ? '目前只會建立站內通知，不會寄出真實 Email。請聯絡系統管理員啟用郵件服務。'
      : '寄送成功表示郵件服務已接受信件，仍請收件者確認收件匣或垃圾郵件匣。';
  const parts = total ? [`已送交郵件服務 ${data.sent} 封`] : ['目前沒有活動異動通知需要寄送'];
  // 開發模式（MAIL_TRANSPORT=console）只印在後端主控台，不可當成已寄出
  if (logged) parts.push(`開發模式僅印在主控台、未實際寄出 ${logged} 封`);
  if (data.pending) parts.push(`等待寄送或自動重試中 ${data.pending} 封；此頁每 10 秒更新狀態`);
  if (data.failed) {
    const who = data.failures.map(item => `${item.user_name || '（未填姓名）'}：${item.last_error || '寄送失敗'}`);
    parts.push(`寄送失敗 ${data.failed} 封（${who.join('；')}）`);
  }
  setStatus(emailStatus, data.failed ? 'error' : '', `異動通知 Email：${parts.join('，')}。`);
}

async function loadEmailStatus(id) {
  const current = ++emailGeneration;
  const token = readAuth()?.token;
  clearTimeout(emailTimer);
  if (!id || !token || editorPanel.hidden) {
    resetEmailStatus();
    return;
  }
  const isCurrent = () => current === emailGeneration && editingId === id &&
    token === readAuth()?.token && !editorPanel.hidden;
  emailPanel.hidden = false;
  emailRefresh.disabled = true;
  emailRetry.hidden = true;
  setStatus(emailStatus, '', '正在確認通知寄送狀態…');
  try {
    const result = await api(`/manage/events/${id}/notification-emails`);
    if (!isCurrent()) return;
    renderEmailStatus(result.data);
    if (result.data.pending) emailTimer = setTimeout(() => loadEmailStatus(id), 10000);
  } catch (error) {
    if (!isCurrent()) return;
    emailServiceStatus.textContent = '';
    setStatus(emailStatus, 'error', `暫時無法確認寄送狀態：${error.message} 活動儲存不受影響，請按「重新整理寄送狀態」再試。`);
    if (error.status === 401) { saveAuth(null); showView(); }
  } finally {
    if (isCurrent()) emailRefresh.disabled = false;
  }
}

emailRefresh.addEventListener('click', () => loadEmailStatus(editingId));
window.addEventListener('pagehide', () => { clearTimeout(emailTimer); emailGeneration += 1; });

emailRetry.addEventListener('click', async () => {
  if (!editingId || emailRetry.disabled) return;
  const id = editingId;
  const current = ++emailGeneration;
  const token = readAuth()?.token;
  const isCurrent = () => current === emailGeneration && editingId === id &&
    token === readAuth()?.token && !editorPanel.hidden;
  clearTimeout(emailTimer);
  emailRetry.disabled = true;
  emailRefresh.disabled = true;
  setStatus(emailStatus, '', '正在重新處理失敗的通知信…');
  try {
    await api(`/manage/events/${id}/notification-emails/retry`, { method: 'POST' });
    if (isCurrent()) await loadEmailStatus(id);
  } catch (error) {
    if (isCurrent()) {
      setStatus(emailStatus, 'error', `重新寄送失敗：${error.message} 請重新整理寄送狀態後再試。`);
      if (error.status === 401) { saveAuth(null); showView(); }
    }
  } finally {
    if (isCurrent()) { emailRetry.disabled = false; emailRefresh.disabled = false; }
  }
});

function startCreate() {
  eventGeneration += 1;
  form.reset();
  clearErrors();
  setEditing(null);
  submitButton.disabled = false;
}

$('#reset-button').addEventListener('click', () => {
  setStatus($('#form-status'), '', '');
  if (editingId) loadEvent(editingId); else startCreate();
});

/* ---------- 表單驗證 ---------- */
function clearErrors() {
  form.querySelectorAll('[aria-invalid]').forEach(node => node.removeAttribute('aria-invalid'));
  form.querySelectorAll('.field-error').forEach(node => { node.textContent = ''; });
}

function setError(name, message) {
  const input = form.elements[name];
  input.setAttribute('aria-invalid', 'true');
  $(`#${name}-error`).textContent = message;
}

// 前端檢查僅為提示，後端仍會再驗證一次
function validate() {
  clearErrors();
  const errors = [];
  const add = (name, message) => { if (!errors.some(e => e.name === name)) errors.push({ name, message }); };

  for (const { name, label, max } of TEXT_FIELDS) {
    const value = form.elements[name].value.trim();
    if (!value) add(name, `請填寫${label}。`);
    else if (max && value.length > max) add(name, `${label}不可超過 ${max} 字。`);
  }
  if (!categorySelect.value) add('category', categorySelect.disabled ? '無法載入活動分類，請重新整理後再試。' : '請選擇活動分類。');
  const times = {};
  for (const name of TIME_FIELDS) {
    const value = form.elements[name].value;
    if (!value) add(name, `請填寫${TIME_LABELS[name]}。`);
    else times[name] = new Date(localInputToIso(value)).getTime();
  }
  const { registration_opens_at: opens, registration_closes_at: closes, starts_at: starts, ends_at: ends } = times;
  if (opens && closes && closes <= opens) add('registration_closes_at', '報名截止時間必須晚於報名開始時間。');
  if (closes && starts && closes > starts) add('registration_closes_at', '報名截止時間不可晚於活動開始時間。');
  if (starts && ends && ends <= starts) add('ends_at', '活動結束時間必須晚於活動開始時間。');

  // US-11 名額上限：留空＝不限；否則為 1–100000 的整數
  const capacityInput = form.elements.capacity;
  const capacity = capacityInput.value.trim();
  if (capacityInput.validity.badInput || (capacity && (!/^\d+$/.test(capacity) || Number(capacity) < 1 || Number(capacity) > MAX_CAPACITY))) {
    add('capacity', `名額上限須為 1 到 ${MAX_CAPACITY} 的整數；不限名額請留空。`);
  }

  errors.forEach(({ name, message }) => setError(name, message));
  return errors;
}

function collectPayload() {
  const payload = {};
  for (const { name } of TEXT_FIELDS) payload[name] = form.elements[name].value.trim();
  payload.category = categorySelect.value;
  for (const name of TIME_FIELDS) payload[name] = localInputToIso(form.elements[name].value);
  payload.is_published = form.elements.is_published.checked;
  const capacity = form.elements.capacity.value.trim();
  payload.capacity = capacity === '' ? null : Number(capacity);
  return payload;
}

/* ---------- 送出：建立或修改 ---------- */
form.addEventListener('submit', async event => {
  event.preventDefault();
  const status = $('#form-status');
  const errors = validate();
  if (errors.length) {
    setStatus(status, 'error', `有 ${errors.length} 個欄位需要修正，請檢查標示紅色的欄位。`);
    form.elements[errors[0].name].focus();
    return;
  }

  const isEdit = editingId !== null;
  const generation = viewGeneration;
  const id = editingId;
  submitButton.disabled = true;
  picker.disabled = true;
  setStatus(status, 'loading', isEdit ? '儲存修改中…' : '建立活動中…');
  try {
    const result = await api(isEdit ? `/events/${id}` : '/events', {
      method: isEdit ? 'PUT' : 'POST',
      body: JSON.stringify(collectPayload())
    });
    if (generation !== viewGeneration) return;
    const saved = result.data;
    fillForm(saved);
    setEditing(saved.id);
    await refreshOptions();
    // US-09（AFR-01）：已公開活動的核心資訊異動或下架時，後端會通知正式與候補報名者，
    // 並回傳通知類型、人數與 Email 寄送結果
    const email = saved.email;
    const emailParts = !email ? []
      : email.error ? ['Email 暫時無法寄送，系統會自動重試']
      : [
        `已送交郵件服務 ${email.sent} 封`,
        ...(email.logged ? [`開發模式僅印在主控台、未實際寄出 ${email.logged} 封`] : []),
        ...(email.retrying ? [`${email.retrying} 封寄送失敗、系統會自動重試`] : []),
        ...(email.failed ? [`${email.failed} 封已達重試上限`] : [])
      ];
    const kind = saved.notification_type === 'event_unpublished' ? '活動下架通知' : '活動異動通知';
    const notified = isEdit && saved.notification_type
      ? (saved.notified_count > 0
        ? `已發送${kind}給 ${saved.notified_count} 位報名者（站內通知）；${emailParts.join('，')}。`
        : `目前沒有報名者，未發送${kind}。`)
      : '';
    setStatus(status, 'success', `${result.message || (isEdit ? '活動更新成功' : '活動建立成功')}：#${saved.id}「${saved.title}」，目前狀態為${saved.is_published ? '已公開' : '未公開'}，名額${saved.capacity == null ? '不限' : ` ${saved.capacity} 人`}。${notified}`);
  } catch (error) {
    if (error.stale || generation !== viewGeneration) return;
    if (error.status === 401) {
      saveAuth(null);
      showView();
      setStatus($('#login-status'), 'error', '登入已失效，請重新登入後再送出。');
      return;
    }
    for (const [name, message] of Object.entries(error.fields || {})) {
      if (document.getElementById(`${name}-error`)) setError(name, message);
    }
    setStatus(status, 'error', `${isEdit ? '修改' : '建立'}失敗：${error.message}`);
  } finally {
    submitButton.disabled = false;
    picker.disabled = false;
  }
});

showView();
