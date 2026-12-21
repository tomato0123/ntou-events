'use strict';

// Run locally only. No Gmail messages are sent by this helper.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const scope = 'https://www.googleapis.com/auth/gmail.send';

function start() {
  const downloads = path.join(os.homedir(), 'Downloads');
  let file = process.argv[2];
  if (!file) {
    const matches = fs.readdirSync(downloads).filter(name => /^client_secret.*\.json$/i.test(name));
    if (matches.length !== 1) throw new Error();
    file = path.join(downloads, matches[0]);
  }
  const { client_id, client_secret } = JSON.parse(fs.readFileSync(file, 'utf8')).installed;
  if (!client_id?.endsWith('.apps.googleusercontent.com') || !client_secret) throw new Error();
  if (process.argv.includes('--check', 3)) return console.log('Desktop client OK');
  const output = path.join(os.homedir(), 'ntou-gmail-' + randomBytes(4).toString('hex') + '.env');
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  let redirect, used = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    let url;
    try { url = new URL(req.url, redirect); } catch { return res.writeHead(400).end(); }
    const params = url.searchParams;
    if (used || req.method !== 'GET' || url.pathname !== '/' || params.get('state') !== state) {
      return res.writeHead(400).end();
    }
    used = true;
    clearTimeout(timer);
    server.close();
    try {
      if (!params.get('code')) throw new Error();
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        body: new URLSearchParams({ client_id, client_secret, code: params.get('code'),
          redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier })
      });
      const data = await response.json();
      if (!response.ok || !data.refresh_token || !data.scope?.split(' ').includes(scope)) throw new Error();
      fs.writeFileSync(output, [
        'GMAIL_CLIENT_ID=' + client_id, 'GMAIL_CLIENT_SECRET=' + client_secret,
        'GMAIL_REFRESH_TOKEN=' + data.refresh_token, ''
      ].join('\n'), { flag: 'wx', mode: 0o600 });
      console.log('授權完成。機密設定檔（請勿分享）：', output);
      res.end('授權完成，請關閉本頁並返回 PowerShell。');
    } catch {
      process.exitCode = 1;
      console.error('授權未完成，請檢查測試帳號、寄信權限及網路後重試。');
      res.writeHead(400).end('授權未完成，請返回 PowerShell。');
    }
  });
  const timer = setTimeout(() => { server.close(); console.error('授權逾時，請重新執行。'); }, 300000);
  server.on('error', () => { clearTimeout(timer); console.error('無法啟動本機授權服務'); process.exitCode = 1; });
  server.listen(0, '127.0.0.1', () => {
    redirect = 'http://127.0.0.1:' + server.address().port + '/';
    const query = new URLSearchParams({ client_id, redirect_uri: redirect, response_type: 'code',
      scope, state, access_type: 'offline', prompt: 'select_account consent',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    console.log('請在本機瀏覽器開啟以下網址，使用專案 Gmail 授權（5 分鐘內）：');
    console.log('https://accounts.google.com/o/oauth2/v2/auth?' + query);
  });
}

try { start(); } catch {
  console.error('請指定電腦版 OAuth JSON 路徑，例如 node server/authorize-gmail.js "完整路徑"');
  process.exitCode = 1;
}
