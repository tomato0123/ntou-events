// US-09 我的通知（notifications.html）
// API：GET /api/users/me/notifications、PATCH /api/users/me/notifications/:id/read、
//      PATCH /api/users/me/notifications/read-all
// 需先載入 api-config.js、auth-session.js、account-nav.js。所有通知內容一律以 textContent 顯示。
(() => {
  'use strict';
  const apiBase = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';
  const list = document.querySelector('#notification-list');
  const status = document.querySelector('#status');
  const readAll = document.querySelector('#read-all');
  const refresh = document.querySelector('#refresh-notifications');
  let generation = 0;
  const timeFormat = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setStatus(type, message) {
    status.textContent = message || '';
    if (type && message) status.dataset.type = type; else delete status.dataset.type;
  }

  async function api(path, method = 'GET', token = window.NtouSession?.getToken() || '') {
    let response;
    try {
      response = await fetch(`${apiBase}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      });
    } catch {
      throw new Error('無法連線到伺服器，請確認後端已啟動後再試一次。');
    }
    let body = null;
    try { body = await response.json(); } catch { /* 非 JSON 回應 */ }
    if (token !== (window.NtouSession?.getToken() || '')) {
      throw Object.assign(new Error('登入狀態已變更。'), { stale: true });
    }
    if (response.status === 401) {
      window.NtouSession?.clear();
      throw Object.assign(new Error('登入已失效，請重新登入。'), { status: 401 });
    }
    if (!response.ok) throw new Error(body?.error || `操作失敗（HTTP ${response.status}）`);
    return body;
  }

  function renderItem(item) {
    const li = element('li', `notification-item${item.read_at ? '' : ' unread'}`);
    li.append(element('h2', '', item.title), element('p', 'notification-message', item.message));

    const meta = element('div', 'notification-meta');
    meta.append(element('span', '', timeFormat.format(new Date(item.created_at))));
    meta.append(element('span', '', item.read_at ? '已讀' : '未讀'));
    if (!item.read_at) {
      const mark = element('button', 'button button-outline button-small', '標為已讀');
      mark.type = 'button';
      mark.addEventListener('click', async () => {
        const current = generation;
        mark.disabled = true;
        try {
          await api(`/users/me/notifications/${item.id}/read`, 'PATCH');
          if (current === generation) await load();
        } catch (error) {
          if (error.stale || current !== generation) return;
          mark.disabled = false;
          setStatus('error', error.message);
        }
      });
      meta.append(mark);
    }
    li.append(meta);
    return li;
  }

  async function load() {
    const current = ++generation;
    const token = window.NtouSession?.getToken() || '';
    if (!token) {
      list.replaceChildren();
      readAll.hidden = true;
      refresh.hidden = true;
      refresh.disabled = false;
      setStatus('', '');
      const login = element('a', '', '登入');
      login.href = window.NtouAccount?.loginHref() || 'login.html?return=notifications.html';
      status.replaceChildren('請先', login, '後查看通知。');
      return;
    }
    refresh.hidden = false;
    refresh.disabled = true;
    readAll.disabled = true;
    setStatus('loading', '載入通知中…');
    try {
      const result = await api('/users/me/notifications', 'GET', token);
      if (current !== generation) return;
      const items = result.data || [];
      list.replaceChildren(...(items.length
        ? items.map(renderItem)
        : [element('li', 'notification-empty', '目前沒有通知。')]));
      readAll.hidden = result.unread_count === 0;
      setStatus('', result.unread_count ? `共 ${result.unread_count} 則未讀通知` : '');
      window.NtouAccount?.refresh();
    } catch (error) {
      if (error.stale || current !== generation) return;
      list.replaceChildren();
      readAll.hidden = true;
      setStatus('error', error.message);
    } finally {
      if (current === generation) { refresh.disabled = false; readAll.disabled = false; }
    }
  }

  readAll.addEventListener('click', async () => {
    const current = generation;
    readAll.disabled = true;
    try {
      await api('/users/me/notifications/read-all', 'PATCH');
      if (current === generation) await load();
    } catch (error) {
      if (!error.stale && current === generation) setStatus('error', error.message);
    } finally {
      readAll.disabled = false;
    }
  });

  refresh.addEventListener('click', load);
  window.addEventListener('focus', () => { if (window.NtouSession?.getToken()) load(); });
  window.addEventListener('ntou:session-change', () => {
    list.replaceChildren();
    readAll.hidden = true;
    load();
  });
  load();
})();
