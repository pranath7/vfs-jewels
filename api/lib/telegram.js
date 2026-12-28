// ============================================================
//  VFS Jewels — Telegram Notification Helper
//  Reads credentials STRICTLY from environment variables.
// ============================================================

function getTelegramCredentials() {
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const chatId = process.env.TELEGRAM_CHAT_ID || '';
  return { token, chatId };
}

async function callTelegramApi(method, payload) {
  const { token, chatId } = getTelegramCredentials();
  if (!token || !chatId) {
    console.warn('⚠️ Telegram: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID missing.');
    return { warning: 'Telegram credentials missing' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, ...payload }),
      signal: AbortSignal.timeout(8000)
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (e) {
      return { raw: text };
    }
  } catch (err) {
    console.error(`❌ Telegram ${method} error:`, err.message);
    return { error: err.message };
  }
}

function sendTelegramMessage(text, parseMode = 'HTML') {
  return callTelegramApi('sendMessage', {
    text,
    parse_mode: parseMode,
    disable_web_page_preview: false
  });
}

function sendTelegramDocumentUrl(documentUrl, caption = '') {
  return callTelegramApi('sendDocument', {
    document: documentUrl,
    caption,
    parse_mode: 'HTML'
  });
}

module.exports = {
  sendTelegramMessage,
  sendTelegramDocumentUrl
};
