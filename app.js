// ===== 設定 =====
const API_BASE = window.NtouConfig.apiBase;

const PAGE_SIZE = 6;

// ===== 狀態 =====
const state = { query: '', category: '', visible: PAGE_SIZE, events: [], loading: false, failed: false };
const categories = new Map();
let requestId = 0; // 避免舊的回應覆蓋新的搜尋結果

const grid = document.querySelector('#event-grid');
const search = document.querySelector('#search');
const dialog = document.querySelector('#event-dialog');
const resultCount = document.querySelector('#result-count');
const emptyState = document.querySelector('#empty-state');
const loadMore = document.querySelector('#load-more');
const categoryFilters = document.querySelector('#category-filters');
const categoryStatus = document.querySelector('#category-status');

// ===== 時間格式（統一 Asia/Taipei）=====
const dateFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', weekday: 'short' });
const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
const yearFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric' });

function eventTime(event) {
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  return `${dateFormat.format(start)} ${timeFormat.format(start)}–${timeFormat.format(end)}`;
}

// 卡片顯示活動本身的時間狀態。
function status(event) {
  const now = Date.now();
  if (now >= new Date(event.ends_at).getTime()) return '已結束';
  if (now >= new Date(event.starts_at).getTime()) return '進行中';
  return '即將開始';
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function categoryLabel(value) {
  return categories.get(value) || value || '未分類';
}

async function loadCategories() {
  const response = await fetch(`${API_BASE}/categories`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { data } = await response.json();
  for (const { value, label } of data) categories.set(value, label);

  for (const [value, label] of [['', '全部'], ...categories]) {
    const button = element('button', 'filter-chip', label);
    button.type = 'button';
    button.dataset.category = value;
    button.addEventListener('click', () => applyFilters(search.value, value));
    categoryFilters.append(button);
  }
  categoryFilters.hidden = false;
}

// ===== 活動卡片 =====
function card(event) {
  const article = element('article', 'event-card');
  const top = element('div', 'card-top');

  const currentStatus = status(event);
  const isOpen = currentStatus === '即將開始';
  top.append(
    element('span', 'event-category', categoryLabel(event.category)),
    element('span', `event-status${isOpen ? '' : ' closed'}`, `${isOpen ? '● ' : ''}${currentStatus}`)
  );

  const meta = element('div', 'event-meta');
  for (const [icon, value] of [['◷', eventTime(event)], ['⌖', event.location]]) {
    const row = element('div', 'meta-row');
    const mark = element('span', 'meta-icon', icon);
    mark.setAttribute('aria-hidden', 'true');
    row.append(mark, element('span', '', value));
    meta.append(row);
  }

  const bottom = element('div', 'card-bottom');
  const details = element('button', 'details-button', '查看活動');
  details.type = 'button';
  details.setAttribute('aria-label', `查看活動：${event.title}`);
  const arrow = element('span', '', '↗');
  arrow.setAttribute('aria-hidden', 'true');
  details.append(arrow);
  details.addEventListener('click', () => showEvent(event.id));
  bottom.append(details);

  article.append(top, element('h3', '', event.title), element('p', 'event-description', event.description), meta, bottom);
  return article;
}

// ===== 取得活動列表 =====
async function fetchEvents() {
  const currentRequest = ++requestId;
  state.loading = true;
  state.failed = false;
  render();

  try {
    const url = new URL(`${API_BASE}/events`, window.location.href);
    if (state.query) url.searchParams.set('search', state.query);
    if (state.category) url.searchParams.set('category', state.category);

    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();

    if (currentRequest !== requestId) return; // 已有更新的請求，丟棄這次結果
    state.events = Array.isArray(json.data) ? json.data : [];
  } catch (error) {
    if (currentRequest !== requestId) return;
    console.error('取得活動列表失敗：', error);
    state.events = [];
    state.failed = true;
  } finally {
    if (currentRequest === requestId) {
      state.loading = false;
      render();
    }
  }
}

// ===== 畫面渲染 =====
function render() {
  emptyState.hidden = true;
  loadMore.hidden = true;

  if (state.loading) {
    grid.replaceChildren(element('p', 'loading', '活動載入中…'));
    resultCount.textContent = '';
    return;
  }

  if (state.failed) {
    const message = element('div', 'error');
    const retry = element('button', 'button button-outline', '重新載入');
    retry.type = 'button';
    retry.addEventListener('click', fetchEvents);
    message.append(element('p', '', '無法載入活動，請確認後端服務已啟動後重試。'), retry);
    grid.replaceChildren(message);
    resultCount.textContent = '';
    return;
  }

  const total = state.events.length;
  grid.replaceChildren(...state.events.slice(0, state.visible).map(card));
  const category = state.category ? ` · 分類「${categoryLabel(state.category)}」` : '';
  const keyword = state.query ? ` · 搜尋「${state.query}」` : '';
  resultCount.textContent = `共 ${total} 場活動${category}${keyword}`;
  emptyState.hidden = total !== 0;
  loadMore.hidden = state.visible >= total;
}

// ===== 活動詳情（呼叫 GET /api/events/{id}）=====
function openDialog(category, title, ...bodyNodes) {
  document.querySelector('#dialog-category').textContent = category;
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-body').replaceChildren(...bodyNodes);
  if (!dialog.open) dialog.showModal();
}

function renderDialog(event) {
  const start = new Date(event.starts_at);
  const info = element('dl');
  const rows = [
    ['活動分類', categoryLabel(event.category)],
    ['日期時間', `${yearFormat.format(start)} / ${eventTime(event)}`],
    ['活動地點', event.location]
  ];
  // 主辦單位目前資料庫沒有欄位，有資料時才顯示
  if (event.organizer) rows.push(['主辦單位', event.organizer]);
  // US-11 名額：null 為不限；額滿時提示仍可報名候補
  if (event.capacity == null) {
    rows.push(['活動名額', '不限名額']);
  } else if (Number.isInteger(event.registered_count)) {
    const remaining = event.remaining_spots ?? Math.max(0, event.capacity - event.registered_count);
    rows.push(['活動名額', remaining > 0
      ? `${event.capacity} 人（剩餘 ${remaining} 名）`
      : `${event.capacity} 人（已額滿，目前候補 ${event.waitlist_count ?? 0} 人，報名將列入候補）`]);
  } else {
    rows.push(['活動名額', `${event.capacity} 人`]);
  }

  for (const [label, value] of rows) {
    info.append(element('dt', '', label), element('dd', '', value));
  }

  openDialog(
    status(event),
    event.title,
    info,
    element('p', 'dialog-description', event.description),
    element('p', 'dialog-notice', '請先登入帳號以進行活動報名。')
  );
}

async function showEvent(id) {
  try {
    const response = await fetch(`${API_BASE}/events/${encodeURIComponent(id)}`);
    if (response.status === 404) throw new Error('找不到該活動，可能已被移除或尚未公開。');
    if (!response.ok) throw new Error(`伺服器回應錯誤（${response.status}）`);
    renderDialog(await response.json());
  } catch (error) {
    console.error('取得活動詳情失敗：', error);
    openDialog('錯誤', '無法顯示活動', element('p', 'dialog-description', error.message));
  }
}

// ===== 篩選與網址同步 =====
function applyFilters(query, category = state.category, { pushHistory = true } = {}) {
  state.query = query.trim();
  state.category = categories.has(category) ? category : '';
  state.visible = PAGE_SIZE;
  search.value = state.query;
  for (const button of categoryFilters.children) {
    button.setAttribute('aria-pressed', String(button.dataset.category === state.category));
  }

  if (pushHistory) {
    const url = new URL(window.location.href);
    if (state.query) url.searchParams.set('q', state.query);
    else url.searchParams.delete('q');
    if (state.category) url.searchParams.set('category', state.category);
    else url.searchParams.delete('category');
    if (url.href !== window.location.href) history.pushState({}, '', url);
  }
  fetchEvents();
}

function readUrl() {
  const params = new URLSearchParams(window.location.search);
  applyFilters(params.get('q') || '', params.get('category') || '', { pushHistory: false });
}

// ===== 事件綁定 =====
document.querySelector('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  applyFilters(search.value);
});

// 清空搜尋框時保留目前分類。
search.addEventListener('input', () => {
  if (search.value === '' && state.query !== '') applyFilters('');
});

document.querySelector('#clear-filters').addEventListener('click', () => {
  applyFilters('', '');
  search.focus();
});

loadMore.addEventListener('click', () => {
  const previousCount = grid.children.length;
  state.visible += PAGE_SIZE;
  render();
  grid.children[previousCount]?.querySelector('button')?.focus();
});

document.querySelector('#close-dialog').addEventListener('click', () => dialog.close());

dialog.addEventListener('click', event => {
  if (event.target === dialog) {
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  }
});

document.querySelectorAll('[data-account]').forEach(button => button.addEventListener('click', () => {
  openDialog('帳號服務', '我的報名', element('p', 'dialog-description', '「我的報名」頁面（UI-04）尚未開放；登入與註冊請使用右上角的帳號選項。'));
}));

async function init() {
  state.loading = true;
  render();
  try {
    await loadCategories();
  } catch (error) {
    console.error('取得活動分類失敗：', error);
    categoryStatus.textContent = '暫時無法載入分類，可以繼續使用關鍵字搜尋。';
    categoryStatus.hidden = false;
  }
  window.addEventListener('popstate', readUrl);
  readUrl();
}

init();
