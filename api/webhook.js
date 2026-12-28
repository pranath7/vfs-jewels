// ============================================================
//  VFS Jewels — Meta WhatsApp Cloud Webhook
//  Exposed at https://www.vfsjewels.store/api/webhook
// ============================================================

const crypto = require('crypto');
const {
  escapeHtml,
  timingSafeEqualStr,
  sanitizeDocId,
  normalizePhone10,
  buildSignedDocUrls,
  getFirestoreDoc,
  sendWhatsAppMessage
} = require('../lib/vfs-server');
const { sendTelegramMessage } = require('../lib/telegram');

function extractOrderId(text) {
  if (!text) return null;
  const t = String(text).trim();

  const orderWordMatch = t.match(/order\s*#?\s*([A-Za-z0-9-]+)/i);
  if (orderWordMatch && orderWordMatch[1]) {
    return sanitizeDocId(orderWordMatch[1].toUpperCase());
  }

  const hashMatch = t.match(/#([A-Za-z0-9-]+)/);
  if (hashMatch && hashMatch[1]) {
    return sanitizeDocId(hashMatch[1].toUpperCase());
  }

  const vfMatch = t.match(/\b(VFS?-?\d+)\b/i);
  if (vfMatch) {
    const raw = vfMatch[1].toUpperCase();
    if (raw.startsWith('VFS')) return sanitizeDocId(raw.replace(/^VFS-?/, 'VFS-'));
    return sanitizeDocId(raw.replace(/^VF-?/, 'VF-'));
  }

  const monthlyMatch = t.match(/\b([A-Z]\d{3,5})\b/i);
  if (monthlyMatch) {
    return sanitizeDocId(monthlyMatch[1].toUpperCase());
  }

  return null;
}

function verifyMetaSignature(req) {
  const appSecret = process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET || '';
  if (!appSecret) return true; // Enforced automatically once META_APP_SECRET is set on Vercel
  const sigHeader = req.headers['x-hub-signature-256'] || '';
  if (!sigHeader.startsWith('sha256=')) return false;
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return timingSafeEqualStr(expected, sigHeader);
}

module.exports = async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // 1. Webhook Verification (GET Request from Meta)
  if (req.method === 'GET') {
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN || '';
    if (!verifyToken) {
      return res.status(500).json({ error: 'WHATSAPP_VERIFY_TOKEN not configured' });
    }
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && timingSafeEqualStr(token, verifyToken)) {
      console.log('✅ Webhook successfully verified by Meta!');
      await sendTelegramMessage('🟢 <b>Meta Webhook Verified:</b> Callback challenge accepted successfully!').catch(() => {});
      res.setHeader('Content-Type', 'text/plain');
      return res.status(200).send(String(challenge || ''));
    }
    return res.status(403).json({ error: 'Verification token mismatch' });
  }

  // 2. Incoming WhatsApp Events (POST Request from Meta)
  if (req.method === 'POST') {
    if (!verifyMetaSignature(req)) {
      console.warn('❌ Meta webhook signature mismatch');
      return res.status(403).json({ error: 'Invalid webhook signature' });
    }

    try {
      const payload = req.body;
      if (payload && payload.object === 'whatsapp_business_account' && Array.isArray(payload.entry)) {
        for (const entry of payload.entry) {
          for (const change of entry.changes || []) {
            for (const msg of change.value?.messages || []) {
              const senderPhone = String(msg.from || '').replace(/\D/g, '');
              const textBody = String(msg.text?.body || '').trim().slice(0, 500);
              const cleanOrderId = extractOrderId(textBody);

              await sendTelegramMessage(
                `📩 <b>Incoming WhatsApp Customer Message:</b>\n` +
                `👤 <b>From:</b> +${escapeHtml(senderPhone)}\n` +
                `💬 <b>Text:</b> "${escapeHtml(textBody)}"\n` +
                `🔍 <b>Extracted Order ID:</b> ${cleanOrderId ? '#' + escapeHtml(cleanOrderId) : 'None detected'}`
              ).catch(() => {});

              if (!cleanOrderId) continue;

              const order = await getFirestoreDoc('orders', cleanOrderId);
              if (!order) {
                await sendTelegramMessage(
                  `⚠️ <b>Order Not Found in Database:</b> #${escapeHtml(cleanOrderId)}\n` +
                  `Customer +${escapeHtml(senderPhone)} asked for invoice.`
                ).catch(() => {});
                continue;
              }

              // Prevent IDOR: ensure sender phone matches the order's customer phone!
              const sender10 = normalizePhone10(senderPhone);
              const order10 = normalizePhone10(order.phone || '');
              if (!sender10 || !order10 || sender10 !== order10) {
                await sendWhatsAppMessage(
                  senderPhone,
                  `🔒 For your privacy, we can only share invoice details for Order #${cleanOrderId} with the registered phone number used at checkout. Please message us from that number or contact +91 9025327860 for help.`
                );
                await sendTelegramMessage(
                  `🛡️ <b>Blocked cross-phone invoice request:</b> #${escapeHtml(cleanOrderId)} requested by +${escapeHtml(senderPhone)}`
                ).catch(() => {});
                continue;
              }

              const displayOrderId = String(order.id || cleanOrderId).replace(/^#/, '');
              const items = Array.isArray(order.items) ? order.items : [];
              const itemsTxt = items.length > 0
                ? items.map((it, idx) =>
                    `${idx + 1}. *${it.name || 'Jewellery Item'}*\n   • Qty: ${it.qty || 1} | Price: ₹${it.price || 0}`
                  ).join('\n')
                : `1. *Fashion Jewellery Order*\n   • Qty: 1 | Price: ₹${order.total || 0}`;

              const { invoiceUrl, photoSlipUrl } = buildSignedDocUrls(displayOrderId);
              const discountSum = Number(order.advanceAdjusted || 0) + Number(order.walletDiscount || 0) + Number(order.couponDiscount || 0);

              const reply =
`📄 *VFS JEWELS — TAX INVOICE & PACKING PHOTO SLIP*
━━━━━━━━━━━━━━━━━━━━━━━━━
📦 *Order ID:* #${displayOrderId}
👤 *Customer:* ${order.name || 'Valued Customer'}
🚚 *Delivery Address:* ${order.address || 'Standard Address'}, ${order.city || ''} ${order.pincode || ''}

🛍️ *PRODUCTS ORDERED:*
${itemsTxt}
━━━━━━━━━━━━━━━━━━━━━━━━━
💰 *Subtotal:* ₹${order.subtotal ?? order.total ?? 0}
🚚 *Shipping:* ₹${order.shipping ?? 0}
💳 *Advance / Discount:* -₹${discountSum}
✅ *Total Amount:* ₹${order.total ?? 0}
💳 *Payment Status:* ${order.status === 'paid' ? 'Paid Online ✅' : 'Payment Verification Pending ⏳'}

🔗 *DOWNLOAD OFFICIAL PDFS (Click to Open):*
📄 *Tax Invoice PDF:*
${invoiceUrl}

📸 *Packing Photo Slip PDF:*
${photoSlipUrl}

━━━━━━━━━━━━━━━━━━━━━━━━━
Thank you for shopping with VFS Jewels! 💎✨
Need help? Reply here anytime.`;

              const replyResult = await sendWhatsAppMessage(senderPhone, reply);
              if (replyResult.ok) {
                await sendTelegramMessage(
                  `✅ <b>WhatsApp Automated Reply Sent!</b>\n` +
                  `📦 <b>Order:</b> #${escapeHtml(displayOrderId)}\n` +
                  `👤 <b>To:</b> +${escapeHtml(senderPhone)}\n` +
                  `📄 <a href="${invoiceUrl}">View Tax Invoice</a>\n` +
                  `📸 <a href="${photoSlipUrl}">View Photo Slip</a>`
                ).catch(() => {});
              } else {
                await sendTelegramMessage(
                  `⚠️ <b>WhatsApp Automated Reply Failed:</b>\n` +
                  `📦 <b>Order:</b> #${escapeHtml(displayOrderId)}\n` +
                  `👤 <b>To:</b> +${escapeHtml(senderPhone)}\n` +
                  `❌ <b>Error:</b> <code>${escapeHtml(String(replyResult.error || replyResult.status).slice(0, 300))}</code>`
                ).catch(() => {});
              }
            }
          }
        }
      }
      return res.status(200).json({ status: 'EVENT_RECEIVED' });
    } catch (err) {
      console.error('❌ Webhook error:', err.message);
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
};
