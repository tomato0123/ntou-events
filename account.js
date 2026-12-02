// UI-03 註冊、登入與 Email 驗證頁面（login.html、register.html、verify-email.html）
// 對應 SRD US-02、UI-03、BFR-01；API：/api/auth/register、/login、/verify-email、/resend-verification
// 前端檢查只作提示，所有規則由後端再驗證。
(() => {
  'use strict';
  const apiBase = window.NtouConfig?.apiBase || 'http://127.0.0.1:8000/api';
  const page = document.body.dataset.accountPage;
  const $ = selector => document.querySelector(selector);

  function setStatus(node, type, message) {
    node.textContent = message || '';
    if (type && message) node.dataset.type = type; else delete node.dataset.type;
  }

  function fieldError(form, name, message) {
    const input = form.elements[name];
    const error = document.getElementById(`${input.id}-error`);
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    if (error) error.textContent = message || '';
    return Boolean(message);
  }

  function clearErrors(form) {
    form.querySelectorAll('[aria-invalid]').forEach(node => node.removeAttribute('aria-invalid'));
    form.querySelectorAll('.account-error').forEach(node => { node.textContent = ''; });
  }

  async function post(path, body) {
    let response;
    try {
      response = await fetch(`${apiBase}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store'
      });
    } catch {
      throw Object.assign(new Error('無法連線到伺服器，請確認後端已啟動後再試一次。'), { status: 0 });
    }
    let data = null;
    try { data = await response.json(); } catch { /* 非 JSON 回應 */ }
    if (!response.ok) {
      throw Object.assign(new Error(data?.error || `操作失敗（HTTP ${response.status}）`), {
        status: response.status,
        retryAfter: Number(response.headers.get('Retry-After')) || 0
      });
    }
    return data;
  }

  function busy(form, isBusy) {
    form.querySelectorAll('button, input, select').forEach(node => { node.disabled = isBusy; });
  }

  // 只允許導回本站的 .html 頁面，避免開放式重新導向
  function safeReturn() {
    const value = new URLSearchParams(location.search).get('return') || '';
    return /^[a-z0-9-]+\.html(\?[^#]*)?$/i.test(value) && !/^(login|register)\.html/i.test(value)
      ? value : 'index.html';
  }

  /* ---------- 登入 ---------- */
  function setupLogin() {
    const form = $('#login-form');
    const status = $('#form-status');
    if (window.NtouSession?.getToken()) {
      setStatus(status, 'info', '你目前已登入；再次登入會切換成新的帳號。');
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      clearErrors(form);
      const email = form.elements.email.value.trim();
      const password = form.elements.password.value;
      let invalid = fieldError(form, 'email', email ? '' : '請輸入校園 Email');
      invalid = fieldError(form, 'password', password ? '' : '請輸入密碼') || invalid;
      if (invalid) {
        form.querySelector('[aria-invalid="true"]').focus();
        return;
      }
      busy(form, true);
      setStatus(status, 'loading', '登入中…');
      try {
        const result = await post('/auth/login', { email, password });
        window.NtouSession.setToken(result.token);
        form.elements.password.value = '';
        setStatus(status, 'success', result.user.email_verified
          ? '登入成功，正在返回…'
          : '登入成功。你的校園 Email 尚未驗證，完成驗證後才能報名活動。正在返回…');
        setTimeout(() => location.assign(safeReturn()), result.user.email_verified ? 300 : 1500);
      } catch (error) {
        busy(form, false);
        setStatus(status, 'error', error.message);
        if (error.status === 401) form.elements.password.select();
      }
    });
  }

  /* ---------- 註冊 ---------- */
  function setupRegister() {
    const form = $('#register-form');
    const status = $('#form-status');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      clearErrors(form);
      const data = {
        name: form.elements.name.value.trim(),
        email: form.elements.email.value.trim(),
        password: form.elements.password.value,
        campus_identity: form.elements.campus_identity.value,
        gender: form.elements.gender.value || null
      };
      const confirm = form.elements.password_confirm.value;
      const checks = [
        ['name', data.name ? '' : '請輸入姓名'],
        ['email', !data.email ? '請輸入校園 Email' : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ? '' : 'Email 格式不正確'],
        ['password', data.password.length < 8 || data.password.length > 128 ? '密碼長度須為 8–128 字元' : ''],
        ['password_confirm', !confirm ? '請再輸入一次密碼' : confirm === data.password ? '' : '兩次輸入的密碼不一致'],
        ['campus_identity', data.campus_identity ? '' : '請選擇校園身分']
      ];
      let firstInvalid = null;
      for (const [name, message] of checks) {
        if (fieldError(form, name, message) && !firstInvalid) firstInvalid = form.elements[name];
      }
      if (firstInvalid) {
        setStatus(status, 'error', '請修正標示的欄位。');
        firstInvalid.focus();
        return;
      }

      busy(form, true);
      setStatus(status, 'loading', '建立帳號中…');
      try {
        const result = await post('/auth/register', data);
        form.hidden = true;
        const sent = result.verification_email?.status === 'sent';
        setStatus(status, sent ? 'success' : 'info', sent
          ? `帳號已建立！驗證信已寄到 ${result.data.email}，請開啟信中的連結完成驗證，再登入報名活動。`
          : `帳號已建立，但驗證信寄送失敗。請稍後到「重新寄送驗證信」再試一次。`);
        const links = document.querySelector('.account-links');
        const resend = document.createElement('a');
        resend.href = `verify-email.html?email=${encodeURIComponent(result.data.email)}`;
        resend.textContent = '沒收到驗證信？';
        const login = document.createElement('a');
        login.href = 'login.html';
        login.textContent = '前往登入';
        links.replaceChildren(login, resend);
        status.focus?.();
      } catch (error) {
        busy(form, false);
        if (error.status === 409) fieldError(form, 'email', error.message);
        else if (error.status === 400 && /Email|網域|信箱/.test(error.message)) fieldError(form, 'email', error.message);
        else if (error.status === 400 && /密碼/.test(error.message)) fieldError(form, 'password', error.message);
        setStatus(status, 'error', error.message);
        form.querySelector('[aria-invalid="true"]')?.focus();
      }
    });
  }

  /* ---------- Email 驗證與重寄 ---------- */
  function setupVerify() {
    const verifySection = $('#verify-section');
    const resendForm = $('#resend-form');
    const resendStatus = $('#resend-status');
    const emailParam = new URLSearchParams(location.search).get('email');
    if (emailParam) resendForm.elements.email.value = emailParam;

    // 驗證碼只保存在記憶體，並立即從網址移除，避免留在瀏覽紀錄或被分享
    const token = new URLSearchParams(location.hash.slice(1)).get('token');
    if (location.hash) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch { /* file:// 可能不支援 */ }
    }

    if (token) {
      verifySection.hidden = false;
      const button = $('#verify-button');
      const status = $('#verify-status');
      button.addEventListener('click', async () => {
        button.disabled = true;
        setStatus(status, 'loading', '驗證中…');
        try {
          const result = await post('/auth/verify-email', { token });
          setStatus(status, 'success', result.message);
          button.hidden = true;
          $('#verify-next').hidden = false;
          // 已登入的分頁重新取得帳號狀態（未驗證標示會消失）
          window.dispatchEvent(new Event('ntou:session-change'));
        } catch (error) {
          setStatus(status, 'error', error.message);
          if (error.status === 409) {
            button.hidden = true;
            $('#verify-next').hidden = false;
          } else if (error.status === 0) {
            button.disabled = false;
          } else {
            button.hidden = true;
            resendForm.elements.email.focus();
          }
        }
      });
    }

    resendForm.addEventListener('submit', async event => {
      event.preventDefault();
      clearErrors(resendForm);
      const email = resendForm.elements.email.value.trim();
      if (fieldError(resendForm, 'email', !email ? '請輸入校園 Email'
        : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? '' : 'Email 格式不正確')) {
        resendForm.elements.email.focus();
        return;
      }
      busy(resendForm, true);
      setStatus(resendStatus, 'loading', '寄送中…');
      try {
        const result = await post('/auth/resend-verification', { email });
        setStatus(resendStatus, 'success', `${result.message}請使用最新一封信中的連結。`);
      } catch (error) {
        setStatus(resendStatus, 'error', error.status === 429 && error.retryAfter
          ? `${error.message}（約 ${error.retryAfter} 秒後可再試）`
          : error.message);
      } finally {
        busy(resendForm, false);
      }
    });
  }

  if (page === 'login') setupLogin();
  else if (page === 'register') setupRegister();
  else if (page === 'verify') setupVerify();
})();
