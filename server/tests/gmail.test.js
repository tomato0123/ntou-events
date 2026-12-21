const test = require('node:test');
const assert = require('node:assert/strict');
const { createMailer, checkMailConfig } = require('../mail-adapter');
const env = { MAIL_TRANSPORT: 'gmail', MAIL_FROM: 'sender@example.test',
  GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh' };
const message = { to: 'recipient@example.test', subject: '驗證信', text: 'hello' };
test('Gmail sends MIME via HTTPS and shares concurrent refreshes', async () => {
  const calls = [];
  const mail = createMailer(env, { request: async (url, options) => {
    calls.push({ url, options });
    return Response.json(url.endsWith('/token') ? { access_token: 'access', expires_in: 3600 } : { id: 'sent' });
  } });
  assert.equal(checkMailConfig(env).ok, true);
  assert.deepEqual(await Promise.all([mail(message), mail(message)]), ['gmail', 'gmail']);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.body.get('grant_type'), 'refresh_token');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer access');
  const raw = Buffer.from(JSON.parse(calls[1].options.body).raw, 'base64url').toString();
  assert.match(raw, /To: recipient@example.test/);
  assert.match(raw, /hello/);
});
test('Gmail rejects missing configuration and hides provider errors', async () => {
  await assert.rejects(createMailer({ MAIL_TRANSPORT: 'gmail' })(message), /GMAIL_CLIENT_ID/);
  for (const status of [400, 403]) {
    const mail = createMailer(env, { request: async url => url.endsWith('/token') && status === 403
      ? Response.json({ access_token: 'access', expires_in: 3600 })
      : new Response('secret', { status }) });
    await assert.rejects(mail(message), e => e.message.includes(String(status)) && !e.message.includes('secret'));
  }
});
