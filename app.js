// ===== 設定 =====
const API_BASE = window.NtouConfig.apiBase;

const PAGE_SIZE = 6;

// ===== 狀態 =====
const state = { query: '', category: '', visible: PAGE_SIZE, events: [], loading: false, failed: false ,view:'list'};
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

const viewListBtn = document.querySelector('#view-list-btn');
const viewMapBtn = document.querySelector('#view-map-btn');
const mapView = document.querySelector('#map-view');
const mapStatusBox = document.querySelector('#map-status-box');
const mapCanvas = document.querySelector('#event-map');
// 海大常見校園地標座標參考（可依實際活動地點持續擴充）
const NTOU_LANDMARKS = [
  { keywords: ['電資大樓', '資工', '電機', '302'], lat:25.150887503635243, lng:121.78013745759067, label: '電資／工學區域' },
  { keywords: ['行政', '演講廳'], lat:25.150290900709997, lng:121.77629768702374, label: '行政大樓' },
  { keywords: ['體育館'], lat:25.150150204565104, lng:121.77937523362762, label: '體育區域' },
  { keywords: ['育樂館'], lat:25.149516513731268, lng:121.77730993276712, label: '體育區域' },
  { keywords: ['圖書館', '海洋'], lat:25.150179216103076, lng:121.77540719366571, label: '圖書館／校區中心' },
  { keywords: ['展示廳'], lat:25.149773875158377, lng:121.77578375582799, label: '展示區域'}
];
const NTOU_DEFAULT_CENTER = { lat: 25.1498, lng: 121.7745 };

let mapInstance = null;
let mapMarkers = [];
let mapScriptPromise = null;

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

// ===== Google Maps 地圖檢視（UI-08）=====
function setMapStatus(type, text) {
  if (!mapStatusBox) return;
  mapStatusBox.hidden = !text;
  mapStatusBox.className = `status-message-box${type ? ` ${type}` : ''}`;
  mapStatusBox.textContent = text;
}

function resolveEventCoordinate(event, index) {
  if (typeof event.lat === 'number' && typeof event.lng === 'number') {
    return { lat: event.lat, lng: event.lng, matched: true };
  }
  const loc = String(event.location || '');
  const hit = NTOU_LANDMARKS.find(item => item.keywords.some(k => loc.includes(k)));
  if (hit) {
    // 同一地標多場活動時做微幅偏移，避免標記完全重疊
    const offset = (index % 5) * 0.00012;
    return { lat: hit.lat + offset, lng: hit.lng + offset, matched: true };
  }
  return {
    lat: NTOU_DEFAULT_CENTER.lat + ((index % 5) - 2) * 0.0002,
    lng: NTOU_DEFAULT_CENTER.lng + ((index % 3) - 1) * 0.0002,
    matched: false
  };
}

function loadGoogleMapsSdk() {
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  const apiKey = window.NtouConfig?.googleMapsApiKey;
  if (!apiKey) {
    return Promise.reject(new Error('尚未設定 Google Maps API Key（window.NtouConfig.googleMapsApiKey）'));
  }
  if (mapScriptPromise) return mapScriptPromise;

  mapScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=zh-TW`;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.maps?.Map) resolve(window.google.maps);
      else reject(new Error('Google Maps 元件初始化失敗'));
    };
    script.onerror = () => {
      mapScriptPromise = null;
      reject(new Error('無法載入 Google Maps 腳本，請檢查網路或 API Key 設定'));
    };
    document.head.appendChild(script);
  });

  return mapScriptPromise;
}

function clearMapMarkers() {
  mapMarkers.forEach(marker => marker.setMap(null));
  mapMarkers = [];
}

function renderFallbackLocationList(events) {
  const list = element('ul', 'fallback-location-list');
  events.forEach((ev, idx) => {
    const coord = resolveEventCoordinate(ev, idx);
    const li = element('li');
    const info = element('span', '', `${ev.title} — ${ev.location || '未提供地點'}（${coord.matched ? '近似校園座標' : '預設海大校區中心'}）`);
    const openBtn = element('button', 'button button-small button-outline', '查看詳情');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => showEvent(ev.id));
    li.append(info, ' ', openBtn);
    list.append(li);
  });
  mapCanvas.replaceChildren(
    element('p', '', '目前無法顯示互動式地圖，仍可點選下方活動查看詳情：'),
    list
  );
}

async function renderMapView() {
  if (!mapView || !mapCanvas) return;
  clearMapMarkers();

  if (!state.events.length) {
    setMapStatus('', '目前沒有可顯示於地圖的活動。');
    mapCanvas.replaceChildren(element('p', '', '尚無活動標記'));
    return;
  }

  setMapStatus('', '正在載入活動地圖…');
  try {
    const maps = await loadGoogleMapsSdk();
    if (!mapInstance) {
      mapInstance = new maps.Map(mapCanvas, {
        center: NTOU_DEFAULT_CENTER,
        zoom: 16
      });
    }

    const bounds = new maps.LatLngBounds();
    state.events.forEach((ev, idx) => {
      const coord = resolveEventCoordinate(ev, idx);
      const position = { lat: coord.lat, lng: coord.lng };
      const marker = new maps.Marker({
        map: mapInstance,
        position,
        title: `${ev.title}（${ev.location || '未提供地點'}）`
      });
      marker.addListener('click', () => showEvent(ev.id));
      mapMarkers.push(marker);
      bounds.extend(position);
    });

    if (state.events.length > 1) {
      mapInstance.fitBounds(bounds);
    } else {
      mapInstance.setCenter(mapMarkers[0].getPosition());
      mapInstance.setZoom(17);
    }

    setMapStatus('success', `已於地圖標示 ${state.events.length} 場活動，點選標記可開啟活動詳情。`);
  } catch (err) {
    console.warn('地圖檢視降級顯示：', err);
    setMapStatus('error', `地圖載入失敗：${err.message}（不影響活動搜尋與瀏覽）`);
    renderFallbackLocationList(state.events);
  }
}

function setViewMode(mode) {
  state.view = mode === 'map' ? 'map' : 'list';
  const isMap = state.view === 'map';

  if (viewListBtn) {
    viewListBtn.setAttribute('aria-pressed', String(!isMap));
    viewListBtn.classList.toggle('button-outline', isMap);
  }
  if (viewMapBtn) {
    viewMapBtn.setAttribute('aria-pressed', String(isMap));
    viewMapBtn.classList.toggle('button-outline', !isMap);
  }

  grid.hidden = isMap;
  loadMore.hidden = isMap || state.visible >= state.events.length;
  if (mapView) mapView.hidden = !isMap;

  if (isMap && !state.loading && !state.failed) {
    renderMapView();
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
  if (state.view === 'map') {
    setViewMode('map');
  }
}

// ===== 彈窗與頁面跳轉 =====
function openDialog(category, title, ...bodyNodes) {
  document.querySelector('#dialog-category').textContent = category;
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-body').replaceChildren(...bodyNodes);
  if (!dialog.open) dialog.showModal();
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

viewListBtn?.addEventListener('click', () => setViewMode('list'));
viewMapBtn?.addEventListener('click', () => setViewMode('map'));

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
