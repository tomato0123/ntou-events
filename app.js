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

// 依報名期間與活動時間判斷狀態
function status(event) {
  const now = Date.now();
  const closeTime = event.registration_closes_at
    ? new Date(event.registration_closes_at).getTime()
    : new Date(event.starts_at).getTime();

  if (now >= new Date(event.ends_at).getTime()) return { text: '已結束', open: false };
  if (now >= new Date(event.starts_at).getTime()) return { text: '進行中', open: false };
  if (event.registration_opens_at && now < new Date(event.registration_opens_at).getTime()) {
    return { text: '尚未開放報名', open: false };
  }
  if (now >= closeTime) return { text: '報名已截止', open: false };
  return { text: '報名開放中', open: true };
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
  top.append(
    element('span', 'event-category', categoryLabel(event.category)),
    element('span', `event-status${currentStatus.open ? '' : ' closed'}`, `${currentStatus.open ? '● ' : ''}${currentStatus.text}`)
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

// ===== 彈窗與頁面跳轉 =====
function openDialog(category, title, ...bodyNodes) {
  document.querySelector('#dialog-category').textContent = category;
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-body').replaceChildren(...bodyNodes);
  if (!dialog.open) dialog.showModal();
}

function openCalendarSubscription() {
  const feed = new URL(`${API_BASE}/calendar.ics`, window.location.href);
  const label = element('label', 'dialog-description', '公開行事曆網址');
  label.htmlFor = 'calendar-feed-url';
  const field = element('input', 'calendar-url');
  field.id = label.htmlFor;
  field.type = 'url';
  field.readOnly = true;
  field.value = feed.href;
  field.addEventListener('focus', () => field.select());

  const instructions = element('p', 'dialog-description',
    '在電腦版 Google Calendar 的「其他日曆」選擇「透過網址」，貼上以下訂閱網址。');
  const notes = ['訂閱包含所有已公開活動，不限於個人已報名活動。Google Calendar 決定更新時間，異動可能不會立即顯示。'];
  if (['localhost', '127.0.0.1', '[::1]'].includes(feed.hostname)) {
    notes.push('本機網址無法讓 Google Calendar 從外部讀取，請在部署後使用公開的 HTTPS 網址。');
  }
  const actions = element('div', 'calendar-actions');
  const copy = element('button', 'button button-outline button-small', '複製訂閱網址');
  const check = element('button', 'button button-outline button-small', '檢查訂閱來源');
  const copyResult = element('p', 'calendar-message');
  const checkResult = element('p', 'calendar-message');
  copyResult.setAttribute('role', 'status');
  checkResult.setAttribute('role', 'status');
  copy.type = check.type = 'button';
  actions.append(copy, check);

  copy.addEventListener('click', async () => {
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(field.value);
      copyResult.textContent = '訂閱網址已複製。';
    } catch {
      field.focus();
      field.select();
      copyResult.textContent = '無法自動複製，請手動複製已選取的網址。';
    } finally {
      copy.disabled = false;
    }
  });

  check.addEventListener('click', async () => {
    check.disabled = true;
    checkResult.textContent = '正在檢查訂閱來源…';
    try {
      const response = await fetch(feed, {
        cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000)
      });
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !/^text\/calendar(?:\s*;|$)/i.test(contentType)) throw new Error();
      const content = (await response.text()).trim();
      if (!/^BEGIN:VCALENDAR\r?\n/.test(content) || !/\r?\nEND:VCALENDAR$/.test(content)) throw new Error();
      checkResult.textContent = '訂閱來源可正常讀取。請前往 Google Calendar 完成訂閱。';
    } catch {
      checkResult.textContent = '訂閱來源暫時無法讀取，請重新檢查。';
    } finally {
      check.textContent = '重新檢查';
      check.disabled = false;
    }
  });

  openDialog('公開活動', '訂閱 Google Calendar',
    instructions, label, field, actions, copyResult, checkResult,
    element('p', 'dialog-notice', notes.join('')));
}

function showEvent(id) {
  window.location.href = `event-detail.html?id=${encodeURIComponent(id)}`;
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
document.querySelector('#subscribe-calendar').addEventListener('click', openCalendarSubscription);

dialog.addEventListener('click', event => {
  if (event.target === dialog) {
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  }
});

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
