const api = window.NtouConfig.apiBase + "/users/me/registrations";
const grid = document.querySelector('#records-grid');
const area = document.querySelector('#records-area');
const stateBox = document.querySelector('#records-state');
const feedback = document.querySelector('#feedback');
const retry = document.querySelector('#retry');
const dialog = document.querySelector('#cancel-dialog');
const confirmButton = document.querySelector('#confirm-cancel');
const keepButton = document.querySelector('#keep-registration');
let records = [];
let filter = 'all';
let selected = null;
let pending = false;
let loaded = false;
let loadVersion = 0;
const dateTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
});
function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}
function formatDate(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? dateTime.format(time) : '暫無有效時間';
}
function showState(title, description, canRetry = false) {
  stateBox.hidden = false;
  document.querySelector('#state-title').textContent = title;
  document.querySelector('#state-description').textContent = description;
  retry.hidden = !canRetry;
}
async function request(url, options = {}) {
  const token = window.NtouSession.getToken();
  if (!token) throw Object.assign(new Error('請先登入'), { status: 401 });
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000), ...options });
  if (!response.ok) {
    let message = '暫時無法處理，請稍後重試。';
    try { message = (await response.json()).error || message; } catch { /* Non-JSON server failure. */ }
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response.json();
}
function validRecord(record) {
  return Number.isSafeInteger(record.id) && ['registered', 'waitlisted', 'cancelled'].includes(record.status) &&
    record.event && typeof record.event.title === 'string' && typeof record.event.location === 'string' &&
    typeof record.registered_at === 'string' && Number.isFinite(Date.parse(record.registered_at));
}
function addCalendarAction(card, record) {
  if (record.status !== 'registered' || record.event.is_published !== true) return;
  const calendar = node('div', 'registration-calendar', '');
  try {
    const href = window.NtouCalendar.buildUrl(record.event);
    const link = node('a', 'button button-outline button-small calendar-link', '加入 Google Calendar');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', '加入 Google Calendar：' + record.event.title);
    calendar.append(link, node('p', 'calendar-message', window.NtouCalendar.instructions));
  } catch {
    const message = node('p', 'calendar-message', '活動資料異常或暫時無法產生日曆連結，請重新載入。');
    message.setAttribute('role', 'status');
    const reload = node('button', 'button button-outline button-small', '重新載入報名紀錄');
    reload.type = 'button';
    reload.addEventListener('click', load);
    calendar.append(message, reload);
  }
  card.append(calendar);
}
function render() {
  if (!loaded) return;
  const matches = records.filter(record => filter === 'all' || record.status === filter ||
    (filter === 'present' && record.attendance_status === 'present'));
  grid.replaceChildren(...matches.map(record => {
    const event = record.event;
    const start = Date.parse(event.starts_at);
    const started = Number.isFinite(start) && start <= Date.now();
    const ended = Date.parse(event.ends_at) <= Date.now();
    const cancelled = record.status === 'cancelled';
    const waiting = record.status === 'waitlisted';
    const badge = cancelled ? '已取消' : waiting
      ? '候補中' + (record.waitlist_position ? ' · 第 ' + record.waitlist_position + ' 順位' : '')
      : record.promoted_at ? '已報名（候補遞補）' : '已報名';
    const card = node('article', 'event-card registration-card', '');
    const top = node('div', 'card-top', '');
    top.append(node('span', 'registration-badge ' + record.status, badge),
      node('span', 'event-status closed', !Number.isFinite(start) ? '活動時間異常' :
        ended ? '活動已結束' : started ? '活動進行中' : '活動未開始'));
    const meta = node('div', 'event-meta', '');
    meta.append(node('div', 'meta-row', `開始 · ${formatDate(event.starts_at)}`),
      node('div', 'meta-row', `結束 · ${formatDate(event.ends_at)}`), node('div', 'meta-row', `地點 · ${event.location}`));
    if (ended && record.status === 'registered') {
      const attendance = { present: '已出席', absent: '未出席' };
      meta.append(node('div', 'meta-row', '出席紀錄 · ' + (attendance[record.attendance_status] || '尚未登記')));
    }
    const bottom = node('div', 'card-bottom', '');
    bottom.append(node('span', 'seats', cancelled ? '已保留取消紀錄' : !Number.isFinite(start) ? '暫時無法確認可取消時間' :
      started ? '活動開始後無法取消' : '活動開始前可取消'));
    if (!cancelled && !started && Number.isFinite(start)) {
      const button = node('button', 'cancel-button', waiting ? '取消候補' : '取消報名');
      button.setAttribute('aria-label', `${button.textContent}：${event.title}`);
      button.addEventListener('click', () => {
        selected = record;
        document.querySelector('#cancel-title').textContent = '確認' + button.textContent + '？';
        document.querySelector('#cancel-description').textContent = `你即將取消「${event.title}」（${formatDate(event.starts_at)}）的${waiting ? "候補" : "報名"}。`;
        document.querySelector('#cancel-error').textContent = '';
        dialog.showModal();
      });
      bottom.append(button);
    }
    card.append(top, node('h3', '', event.title), meta,
      node('p', 'registration-date', `報名時間 · ${formatDate(record.registered_at)} · 紀錄 #${record.id}`), bottom);
    addCalendarAction(card, record);
    return card;
  }));
  feedback.textContent = '共 ' + matches.length + ' 筆紀錄';
  stateBox.hidden = matches.length > 0;
  if (!matches.length) showState(records.length ? '沒有符合的報名紀錄' : '目前沒有報名紀錄', records.length ? '試試切換其他報名狀態。' : '到活動探索看看感興趣的活動吧。');
  document.querySelectorAll('[data-status]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.status === filter)));
}
async function load() {
  const version = ++loadVersion;
  dialog.close();
  selected = null;
  loaded = false;
  records = [];
  grid.replaceChildren();
  feedback.textContent = '';
  area.setAttribute('aria-busy', 'true');
  showState('正在載入報名紀錄…', '請稍候。');
  document.querySelector('#login').hidden = true;
  try {
    const result = await request(api);
    if (version !== loadVersion) return;
    if (!Array.isArray(result.data) || !result.data.every(validRecord)) throw new Error('資料格式不正確，請稍後重試。');
    records = result.data.sort((a, b) => Date.parse(b.registered_at) - Date.parse(a.registered_at) || b.id - a.id);
    loaded = true;
    render();
  } catch (error) {
    if (version !== loadVersion) return;
    showState(error.status === 401 ? '請先登入' : '無法載入報名紀錄',
      error.status === 401 ? '登入後即可查看自己的報名紀錄。' : '無法取得資料，請確認服務可用後重試。', error.status !== 401);
    document.querySelector('#login').hidden = error.status !== 401;
  } finally { if (version === loadVersion) area.setAttribute('aria-busy', 'false'); }
}
document.querySelector('#record-filters').addEventListener('click', event => {
  const button = event.target.closest('button[data-status]');
  if (!button) return;
  filter = button.dataset.status;
  render();
});
retry.addEventListener('click', load);
keepButton.addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
confirmButton.addEventListener('click', async () => {
  if (pending || !selected) return;
  const version = loadVersion;
  pending = true;
  confirmButton.disabled = keepButton.disabled = true;
  confirmButton.textContent = '取消處理中…';
  document.querySelector('#cancel-error').textContent = '';
  try {
    const result = await request(`${api}/${selected.id}`, {
      method: 'DELETE'
    });
    if (version !== loadVersion) return;
    if (result.data?.id !== selected.id || result.data?.status !== 'cancelled') throw new Error('未能確認取消結果，請重新載入紀錄確認。');
    selected.status = 'cancelled';
    dialog.close();
    render();
    feedback.textContent = result.message + '，紀錄已保留。';
    // The triggering button no longer exists after rendering.
    document.querySelector(`[data-status="${filter}"]`).focus();
  } catch (error) {
    document.querySelector('#cancel-error').textContent = error.status ? error.message : '未能確認取消結果，請稍後重試或重新載入紀錄。';
  } finally {
    pending = false;
    confirmButton.disabled = keepButton.disabled = false;
    confirmButton.textContent = '確認取消';
  }
});
window.addEventListener('ntou:session-change', load);
window.addEventListener('pageshow', event => { if (event.persisted) load(); });
load();
