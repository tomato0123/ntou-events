// 各頁共用的帳號區（UI-03）：顯示登入／註冊或目前登入者與登出，並依角色顯示管理入口。
// 需先載入 api-config.js 與 auth-session.js。目前使用者一律向後端 GET /api/users/me 查詢，
// 不以 Token 內容判斷權限；實際授權仍由後端負責。
(() => {
  'use strict';
  const apiBase = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';
  const session = window.NtouSession;
  const slot = document.querySelector('[data-account-nav]');
  let generation = 0;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 登入後回到目前頁面（只允許本站的 .html 頁面）
  function returnPath() {
    const page = location.pathname.split('/').pop() || 'index.html';
    return /^[a-z0-9-]+\.html$/i.test(page) && !['login.html', 'register.html'].includes(page)
      ? page + location.search
      : 'index.html';
  }

  function applyRoleVisibility(role) {
    document.querySelectorAll('[data-requires-role]').forEach(node => {
      node.hidden = !role || !node.dataset.requiresRole.split(/\s+/).includes(role);
    });
  }

  function renderSignedOut() {
    applyRoleVisibility(null);
    if (!slot) return;
    const login = element('a', 'button button-small', '登入');
    login.href = `login.html?return=${encodeURIComponent(returnPath())}`;
    const register = element('a', 'account-nav-link', '註冊');
    register.href = 'register.html';
    slot.replaceChildren(register, login);
  }

  function renderSignedIn(user) {
    applyRoleVisibility(user.role);
    if (!slot) return;
    const name = element('span', 'account-nav-name', user.name || user.email);
    // US-09：通知入口，未讀數量由 loadUnreadCount() 補上
    const notifications = element('a', 'account-nav-link', '通知');
    notifications.href = 'notifications.html';
    notifications.dataset.notificationsLink = '';
    const children = [notifications, name];
    if (!user.email_verified) {
      const badge = element('a', 'account-nav-badge', '未驗證');
      badge.href = `verify-email.html?email=${encodeURIComponent(user.email)}`;
      badge.title = '尚未完成校園 Email 驗證，完成後才能報名活動';
      children.push(badge);
    }
    const logout = element('button', 'button button-outline button-small', '登出');
    logout.type = 'button';
    logout.addEventListener('click', () => {
      session?.clear();
      location.href = 'index.html';
    });
    children.push(logout);
    slot.replaceChildren(...children);
  }

  // US-09：顯示未讀通知數量；查詢失敗只是不顯示數字，不影響登入狀態
  async function loadUnreadCount(token, current) {
    const link = slot?.querySelector('[data-notifications-link]');
    if (!link) return;
    try {
      const response = await fetch(`${apiBase}/users/me/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      });
      if (!response.ok || current !== generation) return;
      const { unread_count: unread } = await response.json();
      if (current !== generation) return;
      link.replaceChildren('通知');
      link.setAttribute('aria-label', unread ? `通知，${unread} 則未讀` : '通知');
      if (unread > 0) {
        const count = element('span', 'account-nav-count', unread > 99 ? '99+' : String(unread));
        count.setAttribute('aria-hidden', 'true');
        link.append(count);
      }
    } catch {
      // 忽略：數量只是提示
    }
  }

  async function refresh() {
    const current = ++generation;
    const token = session?.getToken() || '';
    if (!token) {
      window.NtouAccount.user = null;
      renderSignedOut();
      return null;
    }
    try {
      const response = await fetch(`${apiBase}/users/me`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      });
      if (current !== generation) return null;
      if (response.status === 401) {
        session.clear();
        return null;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const user = await response.json();
      window.NtouAccount.user = user;
      renderSignedIn(user);
      loadUnreadCount(token, current);
      window.dispatchEvent(new CustomEvent('ntou:account', { detail: user }));
      return user;
    } catch {
      // 後端暫時無法連線：保留登入狀態，不當成登出
      if (slot && current === generation) {
        slot.replaceChildren(element('span', 'account-nav-name', '帳號狀態暫時無法取得'));
      }
      return null;
    }
  }

  window.NtouAccount = { user: null, refresh, loginHref: () => `login.html?return=${encodeURIComponent(returnPath())}` };
  window.addEventListener('ntou:session-change', refresh);
  // 從其他分頁回來（例如完成 Email 驗證後）重新確認狀態
  window.addEventListener('focus', () => { if (session?.getToken()) refresh(); });
  refresh();
})();
