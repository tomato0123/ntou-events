const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createMailer,
  checkMailConfig,
  readSmtpConfig,
  MailConfigError,
  sentMails
} = require('../mail-adapter');

// 共用寄信服務（US-02、US-09、US-11）：SMTP 以替身取代 Nodemailer 的 createTransport，不連線真實郵件伺服器。
// 測試帳密皆為虛構值。

const smtpEnv = {
  MAIL_TRANSPORT: 'smtp',
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'mailer@example.test',
  SMTP_PASS: 'fake-app-password-123',
  MAIL_FROM: '海大活動報名系統 <noreply@example.test>'
};

function fakeTransport({ fail } = {}) {
  const calls = { options: null, sent: [] };
  const createTransport = options => {
    calls.options = options;
    return {
      async sendMail(message) {
        if (fail) throw fail;
        calls.sent.push(message);
        return { messageId: '<test@example.test>' };
      }
    };
  };
  return { calls, createTransport };
}

const message = { to: 'student@example.test', subject: '主旨', text: '內容' };

test('SMTP：設定正確時經 Nodemailer 寄出，使用 MAIL_FROM 並回傳 smtp', async () => {
  const fake = fakeTransport();
  const send = createMailer(smtpEnv, { createTransport: fake.createTransport });
  assert.equal(await send(message), 'smtp');
  assert.deepEqual(fake.calls.sent, [{ ...message, from: smtpEnv.MAIL_FROM }]);
  assert.equal(fake.calls.options.host, 'smtp.example.test');
  assert.equal(fake.calls.options.port, 587);
  assert.equal(fake.calls.options.secure, false);
  assert.deepEqual(fake.calls.options.auth, { user: smtpEnv.SMTP_USER, pass: smtpEnv.SMTP_PASS });
  assert.ok(fake.calls.options.connectionTimeout > 0, '設定逾時，避免寄信卡住');
});

test('SMTP：未指定 SMTP_SECURE 時 465 用 TLS、其他埠用 STARTTLS；可不設帳密', () => {
  assert.equal(readSmtpConfig({ ...smtpEnv, SMTP_SECURE: '', SMTP_PORT: '465' }).config.secure, true);
  assert.equal(readSmtpConfig({ ...smtpEnv, SMTP_SECURE: '', SMTP_PORT: '587' }).config.secure, false);
  assert.equal(readSmtpConfig({ ...smtpEnv, SMTP_USER: '', SMTP_PASS: '' }).config.auth, undefined);
});

test('SMTP：寄送失敗時丟出錯誤，訊息不含帳號與密碼', async () => {
  const smtpFailure = Object.assign(
    new Error(`Invalid login: 535 auth failed for ${smtpEnv.SMTP_USER} with ${smtpEnv.SMTP_PASS}`),
    { code: 'EAUTH', responseCode: 535 }
  );
  const send = createMailer(smtpEnv, { createTransport: fakeTransport({ fail: smtpFailure }).createTransport });
  await assert.rejects(send(message), error => {
    assert.match(error.message, /^SMTP 寄送失敗（535）：/);
    assert.ok(!error.message.includes(smtpEnv.SMTP_PASS), '不可洩漏密碼');
    assert.ok(!error.message.includes(smtpEnv.SMTP_USER), '不可洩漏帳號');
    assert.equal(error.code, 'EAUTH');
    return true;
  });
});

test('SMTP：設定缺漏或錯誤時明確回報，不假裝寄出，也不改用 console', async () => {
  const cases = [
    [{ SMTP_HOST: '' }, /未設定 SMTP_HOST/],
    [{ SMTP_PORT: 'abc' }, /SMTP_PORT/],
    [{ SMTP_PORT: '70000' }, /SMTP_PORT/],
    [{ SMTP_SECURE: 'yes' }, /SMTP_SECURE/],
    [{ SMTP_PASS: '' }, /SMTP_USER 與 SMTP_PASS/],
    [{ MAIL_FROM: '' }, /未設定 MAIL_FROM/],
    [{ MAIL_FROM: 'not-an-email' }, /MAIL_FROM 必須是有效/]
  ];
  for (const [override, pattern] of cases) {
    const fake = fakeTransport();
    const before = sentMails.length;
    const send = createMailer({ ...smtpEnv, ...override }, { createTransport: fake.createTransport });
    await assert.rejects(send(message), error => error instanceof MailConfigError && pattern.test(error.message));
    assert.equal(fake.calls.options, null, '設定錯誤時不建立連線');
    assert.equal(sentMails.length, before, '不改用 console 模式');
    const check = checkMailConfig({ ...smtpEnv, ...override });
    assert.equal(check.ok, false);
    assert.ok(!JSON.stringify(check).includes(smtpEnv.SMTP_PASS), '檢查結果不含密碼');
  }
  assert.deepEqual(checkMailConfig(smtpEnv), { transport: 'smtp', ok: true, errors: [] });
});

test('不支援的 MAIL_TRANSPORT 一律寄送失敗', async () => {
  await assert.rejects(createMailer({ MAIL_TRANSPORT: 'sendgrid' })(message), /不支援的 MAIL_TRANSPORT：sendgrid/);
  assert.equal(checkMailConfig({ MAIL_TRANSPORT: 'sendgrid' }).ok, false);
});

test('console：預設模式只記錄在主控台並回傳 console（呼叫端不可視為已寄出）', async () => {
  const log = console.log;
  console.log = () => {};
  try {
    const before = sentMails.length;
    assert.equal(await createMailer({})(message), 'console');
    assert.equal(sentMails.length, before + 1);
    assert.deepEqual(checkMailConfig({}), { transport: 'console', ok: true, errors: [] });
  } finally {
    console.log = log;
  }
});

// ---------- 回歸：US-02 驗證信與 US-11 遞補通知共用同一寄信服務 ----------

test('US-02 回歸：SMTP 寄出驗證信時狀態為 sent；設定錯誤時為 failed 且帳號仍建立', async () => {
  process.env.ALLOWED_CAMPUS_EMAIL_DOMAINS = 'mail.ntou.edu.tw';
  process.env.PUBLIC_APP_URL = 'http://127.0.0.1:8000';
  const { register } = require('../auth-service');
  const { mockUsers } = require('../registration-service');
  const database = { isMock: true };
  const input = email => ({ name: '測試', email, password: 'correct horse battery', campus_identity: 'student' });
  const error = console.error;
  console.error = () => {};
  try {
    const fake = fakeTransport();
    const ok = await register(input('a01@mail.ntou.edu.tw'), database,
      createMailer(smtpEnv, { createTransport: fake.createTransport }));
    assert.equal(ok.verification_email.status, 'sent');
    assert.equal(fake.calls.sent[0].to, 'a01@mail.ntou.edu.tw');
    assert.match(fake.calls.sent[0].text, /verify-email\.html#token=/);

    const broken = await register(input('a02@mail.ntou.edu.tw'), database,
      createMailer({ ...smtpEnv, SMTP_HOST: '' }, { createTransport: fakeTransport().createTransport }));
    assert.equal(broken.verification_email.status, 'failed');
    assert.ok(mockUsers.some(user => user.email === 'a02@mail.ntou.edu.tw'), '寄信失敗不刪除帳號');
  } finally {
    console.error = error;
    mockUsers.length = 0;
  }
});

test('US-11 回歸：遞補通知經 SMTP 寄出；寄送失敗只記錄，不丟出錯誤', async () => {
  const waitlist = require('../waitlist');
  const promotion = { registration_id: 1, user_id: 1, email: 'w@example.test', name: '候補者',
    event_id: 1, title: '海洋講座', location: '體育館', starts_at: '2030-01-01T10:00:00Z' };
  const fake = fakeTransport();
  waitlist.setMailer(createMailer(smtpEnv, { createTransport: fake.createTransport }));
  const error = console.error;
  console.error = () => {};
  try {
    await waitlist.notifyPromotions([promotion]);
    assert.equal(fake.calls.sent.length, 1);
    assert.match(fake.calls.sent[0].subject, /候補遞補成功：海洋講座/);
    assert.equal(fake.calls.sent[0].from, smtpEnv.MAIL_FROM);

    waitlist.setMailer(createMailer(smtpEnv, { createTransport: fakeTransport({ fail: new Error('down') }).createTransport }));
    await waitlist.notifyPromotions([promotion]);
  } finally {
    console.error = error;
    waitlist.setMailer(null);
  }
});
