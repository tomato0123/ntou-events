// 寄信介面（US-02 驗證信、US-09 活動異動通知、US-11 候補遞補通知共用）。
//
// MAIL_TRANSPORT 決定寄送方式：
// - console（預設）：開發模式，不寄出真實信件，只把收件者與內容印在後端主控台；
//   寄信函式回傳 'console'，呼叫端必須把它當成「未實際寄出」，不可顯示為已寄出。
// - smtp：使用 Nodemailer 經 SMTP 實際寄出，成功回傳 'smtp'。
//   設定由 SMTP_HOST、SMTP_PORT、SMTP_SECURE、SMTP_USER、SMTP_PASS、MAIL_FROM 提供。
//   設定缺漏或錯誤時，每次寄信都丟出 MailConfigError，不會假裝寄出，也不會自動改用 console。
// 寄送失敗一律丟出錯誤；錯誤訊息已移除 SMTP 帳號與密碼，可寫入日誌或資料庫。
const nodemailer = require('nodemailer');

// 最近寄出的信件（只保留在記憶體，供本機預覽與測試讀取）
const sentMails = [];

const TRANSPORTS = ['console', 'smtp', 'gmail'];

function gmailErrors(env) {
  const errors = ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN']
    .filter(key => !env[key]?.trim()).map(key => '未設定 ' + key);
  if (!validSender(env.MAIL_FROM || '')) errors.push('請設定 MAIL_FROM');
  return errors;
}

class MailConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MailConfigError';
    this.code = 'MAIL_CONFIG';
  }
}

function createConsoleMailer() {
  return async message => {
    sentMails.push({ ...message, sent_at: new Date().toISOString() });
    if (sentMails.length > 50) sentMails.shift();
    console.log(`\n[Email｜開發模式，未實際寄出]\n收件者：${message.to}\n主旨：${message.subject}\n${message.text}\n`);
    return 'console';
  };
}

function getMailTransport(env = process.env) {
  return String(env.MAIL_TRANSPORT || 'console').trim().toLowerCase();
}

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// MAIL_FROM 可為「名稱 <email>」或純 email
function validSender(value) {
  const match = /<([^<>]+)>\s*$/.exec(value);
  return EMAIL_PATTERN.test((match ? match[1] : value).trim());
}

/**
 * 讀取並檢查 SMTP 設定。回傳 { config } 或 { errors }；錯誤訊息只列出變數名稱，不含其值。
 */
function readSmtpConfig(env = process.env) {
  const errors = [];
  const host = String(env.SMTP_HOST || '').trim();
  const portText = String(env.SMTP_PORT || '').trim();
  const secureText = String(env.SMTP_SECURE || '').trim().toLowerCase();
  const user = String(env.SMTP_USER || '').trim();
  const pass = env.SMTP_PASS ? String(env.SMTP_PASS) : '';
  const from = String(env.MAIL_FROM || '').trim();

  if (!host) errors.push('未設定 SMTP_HOST');
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) errors.push('SMTP_PORT 必須是 1 到 65535 的整數');
  if (secureText && !['true', 'false'].includes(secureText)) errors.push('SMTP_SECURE 只能是 true 或 false');
  if (Boolean(user) !== Boolean(pass)) errors.push('SMTP_USER 與 SMTP_PASS 必須同時設定（或同時留空）');
  if (!from) errors.push('未設定 MAIL_FROM');
  else if (!validSender(from)) errors.push('MAIL_FROM 必須是有效的寄件者 Email');

  if (errors.length) return { errors };
  return {
    config: {
      host,
      port,
      // 未指定時依慣例：465 使用 TLS 直連，其他埠以 STARTTLS 升級
      secure: secureText ? secureText === 'true' : port === 465,
      auth: user ? { user, pass } : undefined,
      from
    }
  };
}

/**
 * 檢查目前寄信設定，供啟動時提示。回傳 { transport, ok, errors }。
 */
function checkMailConfig(env = process.env) {
  const transport = getMailTransport(env);
  if (transport === 'console') return { transport, ok: true, errors: [] };
  if (transport === 'gmail') {
    const errors = gmailErrors(env);
    return { transport, ok: !errors.length, errors };
  }
  if (transport !== 'smtp') {
    return { transport, ok: false, errors: [`不支援的 MAIL_TRANSPORT：${transport}（可用值：${TRANSPORTS.join('、')}）`] };
  }
  const { errors = [] } = readSmtpConfig(env);
  return { transport, ok: errors.length === 0, errors };
}

// 從錯誤訊息移除 SMTP 帳號與密碼，避免寫入日誌、資料庫或回傳前端
function redact(text, secrets) {
  return secrets
    .filter(secret => secret && secret.length >= 3)
    .reduce((result, secret) => result.split(secret).join('***'), String(text || ''));
}

function smtpError(error, config) {
  const secrets = [config.auth?.pass, config.auth?.user];
  const detail = redact(error?.message || error, secrets).replace(/\s+/g, ' ').slice(0, 300);
  const code = error?.responseCode || error?.code;
  const wrapped = new Error(`SMTP 寄送失敗${code ? `（${code}）` : ''}：${detail}`);
  wrapped.code = error?.code || 'SMTP_ERROR';
  return wrapped;
}

function createSmtpMailer(env, createTransport) {
  const { config, errors } = readSmtpConfig(env);
  if (errors) {
    const error = new MailConfigError(`SMTP 設定錯誤：${errors.join('；')}`);
    return async () => { throw error; };
  }
  const transport = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
  return async message => {
    try {
      await transport.sendMail({ ...message, from: config.from });
    } catch (error) {
      throw smtpError(error, config);
    }
    return 'smtp';
  };
}

/**
 * 建立寄信函式：mailer({ to, subject, text }) → 'console' | 'smtp'，失敗時丟出錯誤。
 * @param {object} env 環境變數
 * @param {{createTransport?: Function}} options 測試用：替換 Nodemailer 的 createTransport
 */
function createMailer(env = process.env, { createTransport = nodemailer.createTransport, request = fetch } = {}) {
  const transport = getMailTransport(env);
  if (transport === 'console') return createConsoleMailer();
  if (transport === 'gmail') {
    const errors = gmailErrors(env);
    if (errors.length) return async () => { throw new MailConfigError(errors.join('；')); };
    return require('./gmail-mailer')(env, request);
  }
  if (transport === 'smtp') return createSmtpMailer(env, createTransport);
  // 未支援的寄送方式一律回報失敗，不改用 console
  const error = new MailConfigError(`不支援的 MAIL_TRANSPORT：${transport}（可用值：${TRANSPORTS.join('、')}）`);
  return async () => { throw error; };
}

module.exports = {
  createMailer,
  getMailTransport,
  checkMailConfig,
  readSmtpConfig,
  MailConfigError,
  sentMails
};
