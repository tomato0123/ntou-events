// 寄信介面（US-02 驗證信、US-11 候補遞補通知共用）。
// 目前提供「主控台模式」（MAIL_TRANSPORT=console，預設）：不寄出真實信件，
// 而是把收件者與驗證連結印在後端主控台，供本機開發與測試使用。
// 正式 SMTP 需小組提供主機與寄件者後再接上（可沿用 loginAndRegist 分支的 nodemailer adapter），
// console 模式回傳 'console'；未回傳狀態代表已寄送，失敗時丟出錯誤。

// 最近寄出的信件（只保留在記憶體，供本機預覽與測試讀取）
const sentMails = [];

function createConsoleMailer() {
  return async message => {
    sentMails.push({ ...message, sent_at: new Date().toISOString() });
    if (sentMails.length > 50) sentMails.shift();
    console.log(`\n[Email｜開發模式，未實際寄出]\n收件者：${message.to}\n主旨：${message.subject}\n${message.text}\n`);
    return 'console';
  };
}

function getMailTransport(env = process.env) {
  return (env.MAIL_TRANSPORT || 'console').toLowerCase();
}

function createMailer(env = process.env) {
  const transport = getMailTransport(env);
  if (transport === 'console') return createConsoleMailer();
  // 尚未支援的寄送方式一律回報失敗，帳號仍會建立，使用者可稍後重寄
  return async () => {
    throw new Error(`不支援的 MAIL_TRANSPORT：${transport}`);
  };
}

module.exports = { createMailer, getMailTransport, sentMails };
