(() => {
  'use strict';

  const API_BASE = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';

  const MOCK_EVENTS = {
    1: {
      id: 1,
      title: '【Mock 測試】海大校園搖滾音樂祭：海風之夜',
      organizer: '熱音社 × 學生會',
      location: '展示廳前廣場（雨備：育樂館）',
      starts_at: '2026-12-20T18:00:00+08:00',
      ends_at: '2026-12-20T21:30:00+08:00',
      registration_opens_at: '2026-11-01T09:00:00+08:00',
      registration_closes_at: '2026-12-19T23:59:00+08:00',
      description: '一年一度的海風之夜又來啦！\n\n本次邀請到多組校內外獨立樂團輪番演出，現場備有限量免費飲品與闖關抽獎活動。\n\n【注意事項】\n1. 請攜帶學生證入場簽到。\n2. 活動前 30 分鐘開放進場。'
    },
    2: {
      id: 2,
      title: '【Mock 測試】AI 與全端網頁開發實戰工作坊（已截止範例）',
      organizer: '資訊工程學系系學會',
      location: '資工系館 302 電腦教室',
      starts_at: '2026-10-10T13:30:00+08:00',
      ends_at: '2026-10-10T16:30:00+08:00',
      registration_opens_at: '2026-10-01T00:00:00+08:00',
      registration_closes_at: '2026-10-09T23:59:00+08:00',
      description: '透過三小時的實作，帶你從零打造串接 RESTful API 的前端介面。此為測試「報名已截止」狀態的假資料。'
    }
  };

  const loadingEl = document.querySelector('#page-loading');
  const errorEl = document.querySelector('#page-error');
  const errorTextEl = document.querySelector('#page-error-text');
  const detailBox = document.querySelector('#event-detail-box');

  const posterTitleEl = document.querySelector('#poster-title');
  const titleEl = document.querySelector('#event-title');
  const organizerEl = document.querySelector('#event-organizer');
  const timeEl = document.querySelector('#event-time');
  const locationEl = document.querySelector('#event-location');
  const categoryEl = document.querySelector('#event-category');
  const regPeriodEl = document.querySelector('#event-reg-period');
  const capacityEl = document.querySelector('#event-capacity');
  const descEl = document.querySelector('#event-description');

  const statusTextEl = document.querySelector('#event-status-text');
  const registerBtn = document.querySelector('#register-btn');
  const messageBox = document.querySelector('#status-message-box');

  // ===== 帳號服務彈窗綁定（與首頁 app.js 一致）=====
  const dialog = document.querySelector('#event-dialog');
  const closeDialogBtn = document.querySelector('#close-dialog');

  const addCalendarBtn = document.querySelector('#add-calendar-btn');
  const calendarMessageBox = document.querySelector('#calendar-message-box');

  function openAccountDialog() {
    if (!dialog) return;
    const catEl = document.querySelector('#dialog-category');
    const dlgTitleEl = document.querySelector('#dialog-title');
    const bodyEl = document.querySelector('#dialog-body');
    if (catEl) catEl.textContent = '帳號服務';
    if (dlgTitleEl) dlgTitleEl.textContent = '我的報名';
    if (bodyEl && typeof document.createElement === 'function') {
      const p = document.createElement('p');
      p.className = 'dialog-description';
      p.textContent = '「我的報名」頁面（UI-04）尚未開放；登入與註冊請使用右上角的帳號選項。';
      bodyEl.replaceChildren(p);
    }
    if (!dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
  }

  if (closeDialogBtn && dialog) {
    closeDialogBtn.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target === dialog && typeof dialog.getBoundingClientRect === 'function') {
        const bounds = dialog.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        ) {
          dialog.close();
        }
      }
    });
  }

  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('[data-account]').forEach(btn => {
      btn.addEventListener('click', openAccountDialog);
    });
  }

  // ===== 時間格式化（Asia/Taipei）=====
  const dateFormat = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short'
  });
  const timeFormat = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  // ===== 日曆整合（UI-08）：實際行為在 calendar-action.js（NtouCalendar）=====
  function setCalendarMessage(type, text) {
    if (!calendarMessageBox) return;
    calendarMessageBox.hidden = !text;
    calendarMessageBox.className = `status-message-box${type ? ` ${type}` : ''}`;
    calendarMessageBox.textContent = text;
  }

  function setupGoogleCalendarAction(event) {
    if (!addCalendarBtn) return;
    setCalendarMessage('', '');
    addCalendarBtn.hidden = false;
    addCalendarBtn.disabled = false;

    addCalendarBtn.onclick = async () => {
      addCalendarBtn.disabled = true;
      try {
        if (!window.NtouCalendar) throw new Error('找不到日曆元件（calendar-action.js）');
        if (!window.NtouCalendar.isAvailable()) throw new Error(window.NtouCalendar.unavailableReason);

        const result = await window.NtouCalendar.addEvent(event);
        setCalendarMessage(result?.status === 'failed' ? 'error' : 'success', result?.message || '已送出日曆請求。');
      } catch (err) {
        console.error('日曆整合失敗：', err);
        setCalendarMessage('error', `無法加入日曆：${err.message}（不影響活動報名）`);
      } finally {
        addCalendarBtn.disabled = false;
      }
    };
  }

  function formatRange(startIso, endIso) {
    const start = new Date(startIso);
    const end = new Date(endIso);
    return `${dateFormat.format(start)} ${timeFormat.format(start)}–${timeFormat.format(end)}`;
  }

  function getEventStatus(event) {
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

  // ===== 依活動狀態轉換報名按鈕顯示與可用性 =====
  function applyRegisterButtonState(currentStatus, isMock,capacity) {
    const joinText=capacity?.full ? '加入候補':'報名活動';
    
    const buttonMap = {
      尚未開放報名: { text: '尚未開放報名', disabled: true },
      報名開放中: { text: joinText, disabled: false },
      報名已截止: { text: '報名已截止', disabled: true },
      進行中: { text: '報名已截止', disabled: true },
      已結束: { text: '報名已截止', disabled: true }
    };

    const config = buttonMap[currentStatus.text] || {
      text: currentStatus.open ? joinText : '報名已截止',
      disabled: !currentStatus.open
    };

    registerBtn.disabled = config.disabled;
    registerBtn.textContent = config.text;

    if (!currentStatus.open) {
      setMessage('', `此活動目前狀態為「${currentStatus.text}」，目前不開放報名。`);
    } else if (isMock) {
      setMessage('', '【Mock 測試模式】目前使用前端假資料展示，可直接點擊「報名活動」測試成功訊息 UI！');
    } else if (!window.NtouSession?.getToken()) {
      setMessage('',capacity?.full ? '此活動名額已滿，登入後報名將列入候補名單。':'目前開放報名中，請先登入帳號後再進行報名。');
    } else {
      setMessage('',capacity?.full ? '此活動名額已滿，點擊「加入候補」將列入候補名單，有人取消時依順序遞補並以 Email 通知。':'目前開放報名中，點擊「報名活動」即可送出報名。');
    }
  }

  // US-11：capacity 為 null 代表不限名額；額滿後仍可報名，但會列入候補
  function capacityInfo(event) {
    if (event.capacity == null) return { text: '不限名額', full: false };
    if (!Number.isInteger(event.registered_count)) return { text: `${event.capacity} 人`, full: false };
    const remaining = event.remaining_spots ?? Math.max(0, event.capacity - event.registered_count);
    if (remaining > 0) return { text: `${event.capacity} 人（剩餘 ${remaining} 名）`, full: false };
    return {
      text: `${event.capacity} 人（已額滿，目前候補 ${event.waitlist_count ?? 0} 人）`,
      full: true
    };
  }

  function setMessage(type, text) {
    messageBox.className = `status-message-box${type ? ` ${type}` : ''}`;
    messageBox.textContent = text;
  }

  function renderEvent(event, isMock = false) {
    const currentStatus = getEventStatus(event);

    document.title = `${event.title}｜海大活動報名系統`;
    posterTitleEl.textContent = event.title;
    titleEl.textContent = event.title;
    organizerEl.textContent = event.organizer || '國立臺灣海洋大學';
    timeEl.textContent = formatRange(event.starts_at, event.ends_at);
    locationEl.textContent = event.location;
    showCategory(event.category);
    renderEventMap(event);

    if (event.registration_opens_at && event.registration_closes_at) {
      regPeriodEl.textContent = `${dateFormat.format(new Date(event.registration_opens_at))} ${timeFormat.format(new Date(event.registration_opens_at))} – ${dateFormat.format(new Date(event.registration_closes_at))} ${timeFormat.format(new Date(event.registration_closes_at))}`;
    } else {
      regPeriodEl.textContent = '即日起至活動開始前';
    }

    const capacity = capacityInfo(event);
    if (capacityEl) capacityEl.textContent = capacity.text;

    descEl.textContent = event.description;

    statusTextEl.textContent = currentStatus.text;
    statusTextEl.className = `status-tag${currentStatus.open ? '' : ' closed'}`;

    applyRegisterButtonState(currentStatus, isMock,capacity);

    registerBtn.onclick = async () => {
      if (registerBtn.disabled) return;

      if (isMock) {
        registerBtn.disabled = true;
        registerBtn.textContent = '報名處理中…';
        await new Promise(resolve => setTimeout(resolve, 300));
        registerBtn.textContent = '已報名';
        setMessage('success', '🎉 【Mock 測試】報名成功！UI 狀態列與訊息顯示區運作正常。');
        return;
      }

      const token = window.NtouSession?.getToken();
      if (!token) {
        setMessage('error', '尚未登入：請先登入帳號後再報名活動。');
        return;
      }

      registerBtn.disabled = true;
      registerBtn.textContent = '報名處理中…';

      try {
        const res = await fetch(`${API_BASE}/events/${encodeURIComponent(event.id)}/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `報名失敗（HTTP ${res.status}）`);

        // US-11：額滿時後端回 201 但狀態為 waitlisted，不能顯示成已報名
        const waitlisted = data.data?.status === 'waitlisted';
        registerBtn.textContent = waitlisted ? '已加入候補' : '已報名';
        setMessage('success', data.message ||
          (waitlisted ? '活動名額已滿，已加入候補名單。' : '報名成功！已將您加入此活動名單。'));
      } catch (err) {
        applyRegisterButtonState(currentStatus, false,capacity);
        setMessage('error', `報名失敗：${err.message}`);
      }
    };

    setupGoogleCalendarAction(event);

    loadingEl.hidden = true;
    detailBox.hidden = false;
  }

  // 分類顯示名稱來自 GET /api/categories；取不到時退回顯示分類代碼，不影響頁面其他內容。
  let categoryLabelsPromise = null;
  function loadCategoryLabels() {
    categoryLabelsPromise ||= fetch(`${API_BASE}/categories`)
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(({ data }) => new Map(data.map(({ value, label }) => [value, label])))
      .catch(err => { console.warn('取得活動分類失敗：', err); return new Map(); });
    return categoryLabelsPromise;
  }

  async function showCategory(value) {
    categoryEl.textContent = value || '未分類';
    if (!value) return;
    const labels = await loadCategoryLabels();
    categoryEl.textContent = labels.get(value) || value;
  }

  // ===== 活動地圖：使用 map-view.js（NtouMap），只標示這一場活動 =====
  const mapSection = document.querySelector('#map-section');
  const mapEl = document.querySelector('#event-map');
  const mapNoteEl = document.querySelector('#map-note');

  async function renderEventMap(event) {
    if (!mapSection || !mapEl) return;
    mapSection.hidden = false;
    mapEl.hidden = false;
    if (mapNoteEl) mapNoteEl.hidden = true;

    try {
      if (!window.NtouMap) throw new Error('找不到地圖元件（map-view.js）');
      if (!window.NtouMap.isAvailable()) throw new Error(window.NtouMap.unavailableReason);

      await window.NtouMap.render(mapEl, [event]);

      const coord = window.NtouCampus?.resolveCoordinate(event, 0);
      if (coord && !coord.matched && mapNoteEl) {
        mapNoteEl.textContent = '無法對應活動地點的精確位置，地圖顯示海大校區中心。';
        mapNoteEl.hidden = false;
      }
    } catch (err) {
      console.warn('活動地圖無法顯示：', err);
      mapEl.hidden = true;
      if (mapNoteEl) {
        mapNoteEl.textContent = `地圖暫時無法顯示：${err.message}（不影響報名）`;
        mapNoteEl.hidden = false;
      }
    }
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');
    const useMock = params.get('mock') === '1';

    if (useMock) {
      renderEvent(MOCK_EVENTS[id] || MOCK_EVENTS[1], true);
      return;
    }

    if (!id) {
      loadingEl.hidden = true;
      errorTextEl.textContent = '缺少活動編號，請從活動列表重新選擇。';
      errorEl.hidden = false;
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/events/${encodeURIComponent(id)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderEvent(data, false);
    } catch (err) {
      console.error('載入活動詳情失敗：', err);
      loadingEl.hidden = true;
      errorTextEl.textContent = `無法載入活動資訊（${err.message}）。`;
      errorEl.hidden = false;
    }
  }

  init();
})();