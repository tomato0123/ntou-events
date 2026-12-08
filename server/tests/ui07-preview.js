// UI-07 使用者權限管理的獨立預覽環境。只綁定 loopback，不讀 .env、不連 PostgreSQL。
// 啟動：npm.cmd run preview:ui07
// 測試登入（僅此預覽環境提供，正式頁面不提供假登入）：
//   http://127.0.0.1:8127/__test__/login/admin    系統管理員
//   http://127.0.0.1:8127/__test__/login/manager  活動管理者（應顯示權限不足）
//   http://127.0.0.1:8127/__test__/login/student  一般使用者（應顯示權限不足）
//   http://127.0.0.1:8127/__test__/logout         清除登入
const express = require('express');
const { randomBytes } = require('node:crypto');

process.env.USE_MOCK_DB = 'true';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
const { mockUsers } = require('../registration-service');
const { generateToken } = require('../auth-middleware');

// 對應原型測試登入的固定 ID（1 一般學生、50 活動管理者、99 系統管理員）與幾位示範帳號
mockUsers.push(
  { id: 1, role: 'user', name: '一般學生（測試登入）', email: 'student@example.test', campus_identity: 'student' },
  { id: 50, role: 'event_manager', name: '活動管理者（測試登入）', email: 'manager@example.test', campus_identity: 'staff' },
  { id: 99, role: 'admin', name: '系統管理員（測試登入）', email: 'admin@example.test', campus_identity: 'staff' },
  { id: 101, role: 'user', name: '王小明（測試）', email: 'ming@example.test', campus_identity: 'student' },
  { id: 102, role: 'event_manager', name: '陳小華（測試）', email: 'hua@example.test', campus_identity: 'teacher' },
  { id: 103, role: 'user', name: '<img src=x onerror=alert(1)>', email: 'xss-check@example.test', campus_identity: 'staff' },
  { id: 104, role: 'user', name: null, email: 'no-name_100%@example.test', campus_identity: null }
);

const accounts = { student: 1, manager: 50, admin: 99 };

// 將 Token 寫入共用的 NtouSession 儲存位置後導向權限管理頁
function sessionPage(token) {
  return `<!doctype html><meta charset="utf-8"><title>UI-07 測試登入</title><script>
    try { ${token ? `sessionStorage.setItem('ntou.auth.token', ${JSON.stringify(token)})` : "sessionStorage.removeItem('ntou.auth.token')"}; } catch {}
    location.replace('/admin-users.html');
  </script>`;
}

const app = express();
app.get('/api-config.js', (req, res) => res.type('js').send('window.NtouConfig = Object.freeze({ apiBase: "/api" });'));
app.get('/__test__/login/:account', (req, res) => {
  const user = mockUsers.find(item => item.id === accounts[req.params.account]);
  if (!user) return res.status(404).send('unknown test account');
  res.set('Cache-Control', 'no-store').type('html').send(sessionPage(generateToken(user)));
});
app.get('/__test__/logout', (req, res) => res.set('Cache-Control', 'no-store').type('html').send(sessionPage('')));
app.use(require('../index'));

if (require.main === module) {
  app.listen(8127, '127.0.0.1', () => console.log(
    'UI-07 預覽：http://127.0.0.1:8127/__test__/login/admin（系統管理員）\n' +
    '權限不足畫面：/__test__/login/manager、/__test__/login/student'));
}

module.exports = app;
