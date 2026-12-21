'use strict';

const nodemailer = require('nodemailer');

module.exports = function gmailMailer(env, request) {
  const mime = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  let token, expires = 0, pending;

  async function post(url, body, headers, stage) {
    let result;
    try {
      result = await request(url, {
        method: 'POST', body, headers, redirect: 'error', signal: AbortSignal.timeout(15000)
      });
      if (result.ok) return await result.json();
    } catch {
      throw new Error('Gmail ' + stage + ' 連線或回應異常');
    }
    // Never log the response body, which may contain secrets or message content.
    throw new Error('Gmail ' + stage + ' HTTP ' + result.status);
  }

  async function refresh() {
    const data = await post('https://oauth2.googleapis.com/token', new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token'
    }), {}, '授權');
    if (!data.access_token) throw new Error('Gmail 授權失敗');
    token = data.access_token;
    expires = Date.now() + (Number(data.expires_in) - 60) * 1000;
    return token;
  }

  return async ({ to, subject, text }) => {
    const { message } = await mime.sendMail({ from: env.MAIL_FROM, to, subject, text });
    if (!token || !(expires > Date.now())) {
      pending ||= refresh().finally(() => { pending = null; });
      await pending;
    }
    const sent = await post('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      JSON.stringify({ raw: message.toString('base64url') }),
      { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, '寄信');
    if (!sent.id) throw new Error('Gmail 未回傳郵件編號');
    return 'gmail';
  };
};
