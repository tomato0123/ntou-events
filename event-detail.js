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
  const regPeriodEl = document.querySelector('#event-reg-period');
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
    if (dlgTitleEl) dlgTitleEl.textContent = '登入與我的報名';
    if (bodyEl && typeof document.createElement === 'function') {
      const p = document.createElement('p');
      p.className = 'dialog-description';
      p.textContent = '登入與報名功能將在後續階段開放。';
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

  // ===== Google Calendar 整合（UI-08）=====
  function toGoogleCalendarUtc(isoString) {
    const date = new Date(isoString);
    if (!Number.isFinite(date.getTime())) return null;
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  }

  function buildGoogleCalendarUrl(event) {
    const startUtc = toGoogleCalendarUtc(event.starts_at);
    const endUtc = toGoogleCalendarUtc(event.ends_at);
    if (!startUtc || !endUtc) {
      throw new Error('活動起訖時間格式不完整，無法建立日曆行程');
    }

    const url = new URL('https://calendar.google.com/calendar/render');
    url.searchParams.set('action', 'TEMPLATE');
    url.searchParams.set('text', event.title || '海大校園活動');
    url.searchParams.set('dates', `${startUtc}/${endUtc}`);
    if (event.location) {
      url.searchParams.set('location', event.location);
    }

    const detailLines = [];
    if (event.organizer) detailLines.push(`主辦單位：${event.organizer}`);
    if (event.description) detailLines.push(event.description);
    detailLines.push(`活動頁面：${window.location.href}`);
    url.searchParams.set('details', detailLines.join('\n\n'));

    return url.toString();
  }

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

    addCalendarBtn.onclick = () => {
      try {
        const calendarUrl = buildGoogleCalendarUrl(event);
        const popup = window.open(calendarUrl, '_blank', 'noopener,noreferrer');

        if (!popup) {
          setCalendarMessage('error', '瀏覽器已阻擋新分頁，請允許彈出視窗後再試一次。');
          return;
        }
        setCalendarMessage('success', '已開啟 Google 日曆新增視窗，請於新分頁確認並儲存行程。');
      } catch (err) {
        console.error('Google 日曆整合失敗：', err);
        setCalendarMessage('error', `無法加入 Google 日曆：${err.message}（不影響活動報名）`);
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
  function applyRegisterButtonState(currentStatus, isMock) {
    const buttonMap = {
      尚未開放報名: { text: '尚未開放報名', disabled: true },
      報名開放中: { text: '報名活動', disabled: false },
      報名已截止: { text: '報名已截止', disabled: true },
      進行中: { text: '報名已截止', disabled: true },
      已結束: { text: '報名已截止', disabled: true }
    };

    const config = buttonMap[currentStatus.text] || {
      text: currentStatus.open ? '報名活動' : '報名已截止',
      disabled: !currentStatus.open
    };

    registerBtn.disabled = config.disabled;
    registerBtn.textContent = config.text;

    if (!currentStatus.open) {
      setMessage('', `此活動目前狀態為「${currentStatus.text}」，目前不開放報名。`);
    } else if (isMock) {
      setMessage('', '【Mock 測試模式】目前使用前端假資料展示，可直接點擊「報名活動」測試成功訊息 UI！');
    } else if (!window.NtouSession?.getToken()) {
      setMessage('', '目前開放報名中，請先登入帳號後再進行報名。');
    } else {
      setMessage('', '目前開放報名中，點擊「報名活動」即可送出報名。');
    }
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

    if (event.registration_opens_at && event.registration_closes_at) {
      regPeriodEl.textContent = `${dateFormat.format(new Date(event.registration_opens_at))} ${timeFormat.format(new Date(event.registration_opens_at))} – ${dateFormat.format(new Date(event.registration_closes_at))} ${timeFormat.format(new Date(event.registration_closes_at))}`;
    } else {
      regPeriodEl.textContent = '即日起至活動開始前';
    }

    descEl.textContent = event.description;

    statusTextEl.textContent = currentStatus.text;
    statusTextEl.className = `status-tag${currentStatus.open ? '' : ' closed'}`;

    applyRegisterButtonState(currentStatus, isMock);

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
        const res = await fetch(`${API_BASE}/events/${encodeURIComponent(event.id)}/registrations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `報名失敗（HTTP ${res.status}）`);

        registerBtn.textContent = '已報名';
        setMessage('success', data.message || '報名成功！已將您加入此活動名單。');
      } catch (err) {
        applyRegisterButtonState(currentStatus, false);
        setMessage('error', `報名失敗：${err.message}`);
      }
    };

    setupGoogleCalendarAction(event);

    loadingEl.hidden = true;
    detailBox.hidden = false;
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