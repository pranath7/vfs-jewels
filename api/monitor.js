// ============================================================
//  VFS Jewels — 24/7 Health Check & Real-Time Error Monitor
//  Exposed at https://www.vfsjewels.store/api/monitor
//  (Serverless Function #12 of 12 — Vercel Hobby limit)
//
//  GET  /api/monitor              -> Public uptime health check (200 ok / 503 degraded)
//  GET  /api/monitor?action=errors -> Admin-only recent error logs
//  POST /api/monitor?action=test   -> Admin-only test Telegram alert
//  POST /api/monitor              -> Client JS / API 5xx error reporter
// ============================================================

const {
  getSafeConfig,
  getRazorpayCredentials,
  getWhatsAppCredentials,
  setCors,
  escapeHtml,
  verifyFirebaseAdminToken,
  addFirestoreDoc,
  listFirestoreCollection
} = require('../lib/vfs-server');
const { sendTelegramMessage } = require('../lib/telegram');

const CLOUDINARY_PROBE_URL =
  'https://res.cloudinary.com/cwx4zame/image/upload/f_auto,q_auto,w_50/v1783183758/pz9zdgce4wgovh7czmzb.webp';

// Lightweight per-instance rate limit & deduplication maps
const _ipBuckets = new Map();
const _dedupeCache = new Map();

const IGNORED_PATTERNS = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /AbortError/i,
  /chrome-extension:\/\//i,
  /moz-extension:\/\//i,
  /safari-extension:\/\//i
];

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = _ipBuckets.get(ip) || { count: 0, resetAt: now + 60000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 60000;
  }
  entry.count += 1;
  _ipBuckets.set(ip, entry);
  if (_ipBuckets.size > 500) _ipBuckets.clear();
  return entry.count <= 15;
}

function shouldSendAlert(fingerprint) {
  const now = Date.now();
  const last = _dedupeCache.get(fingerprint) || 0;
  if (now - last < 5 * 60 * 1000) return false;
  _dedupeCache.set(fingerprint, now);
  if (_dedupeCache.size > 500) _dedupeCache.clear();
  return true;
}

async function probeService(name, url, method = 'GET') {
  const start = Date.now();
  try {
    const res = await fetch(url, { method, signal: AbortSignal.timeout(5000) });
    return { name, ok: res.ok, status: res.status, latencyMs: Date.now() - start };
  } catch (e) {
    return { name, ok: false, status: 0, latencyMs: Date.now() - start, error: e.message };
  }
}

function getIstTimestamp() {
  return new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

module.exports = async (req, res) => {
  setCors(req, res, 'GET,POST,OPTIONS');
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // ── GET: Health check or admin error log fetch ──
  if (req.method === 'GET') {
    if (req.query?.action === 'errors') {
      const admin = await verifyFirebaseAdminToken(req);
      if (!admin) return res.status(401).json({ error: 'Unauthorized' });
      const logs = await listFirestoreCollection('error_logs', 100);
      logs.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
      return res.status(200).json({ ok: true, count: logs.length, errors: logs.slice(0, 50) });
    }

    const cfg = getSafeConfig();
    const rzp = getRazorpayCredentials();
    const wa = getWhatsAppCredentials();

    const [firestore, cloudinary] = await Promise.all([
      probeService(
        'firestore',
        `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents/products?pageSize=1`
      ),
      probeService('cloudinary', CLOUDINARY_PROBE_URL, 'HEAD')
    ]);

    const env = {
      razorpay: Boolean(rzp.keyId && rzp.keySecret),
      razorpayWebhook: Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
      whatsapp: Boolean(wa.token && wa.phoneId),
      whatsappVerifyToken: Boolean(process.env.WHATSAPP_VERIFY_TOKEN),
      metaAppSecret: Boolean(process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET),
      telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
      docSigning: Boolean(process.env.INVOICE_SIGNING_SECRET),
      cronAuth: Boolean(process.env.CRON_SECRET),
      firebaseServiceAccount: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    };

    const healthy = firestore.ok && cloudinary.ok;
    return res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      istTime: getIstTimestamp(),
      paymentsPaused: Boolean(cfg.storeStatus?.paymentsPaused),
      checks: { firestore, cloudinary },
      env
    });
  }

  // ── POST: Admin test alert or frontend error report ──
  if (req.method === 'POST') {
    if (req.query?.action === 'test') {
      const admin = await verifyFirebaseAdminToken(req);
      if (!admin) return res.status(401).json({ error: 'Unauthorized' });
      const result = await sendTelegramMessage(
        `✅ <b>VFS Jewels Monitoring Active</b>\n` +
        `🕒 <b>Time:</b> ${escapeHtml(getIstTimestamp())}\n` +
        `👤 <b>Triggered by:</b> ${escapeHtml(admin.email || 'admin')}\n` +
        `All error alerts will appear here with exact page, file, line, and stack trace.`,
        'HTML'
      );
      return res.status(200).json({ ok: true, telegramConfigured: !result.warning, result: result.ok ? 'sent' : (result.warning || 'check_env') });
    }

    const clientIp = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
    if (!checkRateLimit(clientIp)) {
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { return res.status(400).json({ ok: false }); }
    }
    body = body || {};

    const message = String(body.message || '').trim().slice(0, 500);
    const source = String(body.source || '').trim().slice(0, 300);
    if (!message) return res.status(400).json({ ok: false, error: 'Missing error message' });

    const combined = `${message} ${source}`;
    if (IGNORED_PATTERNS.some(re => re.test(combined))) {
      return res.status(200).json({ ok: true, ignored: true });
    }

    const type = String(body.type || 'js_error').slice(0, 40);
    const page = String(body.page || '').slice(0, 300);
    const lineno = Number(body.lineno || 0) || 0;
    const colno = Number(body.colno || 0) || 0;
    const stack = String(body.stack || '').slice(0, 1200);
    const userAgent = String(body.userAgent || req.headers['user-agent'] || '').slice(0, 200);
    const fingerprint = `${type}|${message.slice(0, 120)}|${source}|${lineno}`;

    const logEntry = {
      timestamp: Date.now(),
      istTime: getIstTimestamp(),
      type,
      message,
      source,
      lineno,
      colno,
      stack,
      page,
      userAgent,
      fingerprint
    };

    // Persist to Firestore error_logs (non-blocking if service account not yet set)
    await addFirestoreDoc('error_logs', logEntry).catch(() => {});

    // Instant deduplicated Telegram alert
    if (shouldSendAlert(fingerprint)) {
      const alertHtml =
        `🚨 <b>VFS JEWELS ERROR ALERT</b>\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `⚠️ <b>Type:</b> ${escapeHtml(type)}\n` +
        `🌐 <b>Page:</b> ${escapeHtml(page || 'unknown')}\n` +
        `❌ <b>Error:</b> <code>${escapeHtml(message)}</code>\n` +
        `📍 <b>Where:</b> <code>${escapeHtml(source || 'unknown')}${lineno ? `:${lineno}:${colno}` : ''}</code>\n` +
        (stack ? `📋 <b>Stack:</b>\n<pre>${escapeHtml(stack.slice(0, 500))}</pre>\n` : '') +
        `📱 <b>Device:</b> ${escapeHtml(userAgent.slice(0, 100))}\n` +
        `🕒 <b>Time:</b> ${escapeHtml(logEntry.istTime)}`;
      await sendTelegramMessage(alertHtml, 'HTML').catch(() => {});
    }

    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
};
