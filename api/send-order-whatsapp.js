// ============================================================
//  VFS Jewels — WhatsApp Order Confirmation API (Vercel Serverless)
//  Exposed at https://www.vfsjewels.store/api/send-order-whatsapp
// ============================================================

const {
  setCors,
  escapeHtml,
  sanitizeDocId,
  normalizePhoneWa,
  buildSignedDocUrls,
  verifyFirebaseAdminToken,
  getFirestoreDoc,
  patchFirestoreDoc,
  sendWhatsAppMessage,
  logWhatsAppEvent
} = require('../lib/vfs-server');
const { sendTelegramMessage, sendTelegramDocumentUrl } = require('../lib/telegram');

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const body = req.body || {};

    // ── Custom Direct Message Handler (ADMIN-ONLY!) ──
    if (req.query?.action === 'custom' || body.message) {
      const admin = await verifyFirebaseAdminToken(req);
      if (!admin) {
        return res.status(401).json({ error: 'Unauthorized: admin authentication required' });
      }
      const { phone, message, recipientName, orderId } = body;
      if (!phone || !message) {
        return res.status(400).json({ error: 'Missing required fields: phone, message' });
      }
      const cleanPhone = normalizePhoneWa(phone);
      const waRes = await sendWhatsAppMessage(cleanPhone, String(message).slice(0, 2000));
      if (!waRes.ok) {
        return res.status(502).json({ error: 'Failed to send WhatsApp message' });
      }

      await logWhatsAppEvent({
        recipient: recipientName || 'Customer',
        phone: cleanPhone,
        type: 'Custom Message',
        orderId: orderId || '',
        status: 'SENT',
        messageId: waRes.messageId,
        preview: String(message)
      });

      return res.status(200).json({ success: true, messageId: waRes.messageId });
    }

    // ── Order Confirmation Notification Handler ──
    const order = body;
    const cleanId = sanitizeDocId(order.id || '');
    const customerPhone = normalizePhoneWa(order.phone || '');
    const totalNum = Number(order.total);

    if (!cleanId || customerPhone.length < 10 || !Number.isFinite(totalNum) || totalNum < 0) {
      return res.status(400).json({ error: 'Missing or invalid required order fields (id, phone, total)' });
    }

    // Do not allow an unauthenticated caller to overwrite an existing order's status to paid
    const existing = await getFirestoreDoc('orders', cleanId);
    const items = Array.isArray(order.items) ? order.items.slice(0, 100) : [];
    const safeName = String(order.name || 'Valued Customer').trim().slice(0, 100);
    const safeAddress = String(order.address || 'N/A').trim().slice(0, 300);
    const safeCity = String(order.city || '').trim().slice(0, 80);
    const safePincode = String(order.pincode || '').replace(/\D/g, '').slice(0, 10);
    const safeCarrier = String(order.carrier || 'DTDC Express').trim().slice(0, 60);
    const safePaymentMethod = String(order.paymentMethod || 'Online / Wallet Credit').trim().slice(0, 60);
    const shipping = (order.shipping !== undefined && order.shipping !== null && order.shipping !== '') ? Number(order.shipping) : 90;
    const subtotal = (order.subtotal !== undefined && order.subtotal !== null && order.subtotal !== '') ? Number(order.subtotal) : totalNum;
    const gstAmount = (order.gstAmount !== undefined && order.gstAmount !== null && order.gstAmount !== '') ? Number(order.gstAmount) : Math.round((subtotal * 3) / 103);

    if (!existing) {
      const sanitizedOrder = {
        id: `#${cleanId}`,
        name: safeName,
        phone: customerPhone.slice(-10),
        address: safeAddress,
        city: safeCity,
        pincode: safePincode,
        carrier: safeCarrier,
        paymentMethod: safePaymentMethod,
        date: String(order.date || new Date().toLocaleDateString('en-IN')).slice(0, 40),
        status: existing?.status || (order.status === 'paid' ? 'pending' : String(order.status || 'pending').slice(0, 30)),
        subtotal,
        shipping,
        gstAmount,
        couponDiscount: Number(order.couponDiscount || 0),
        walletDiscount: Number(order.walletDiscount || 0),
        advanceAdjusted: Number(order.advanceAdjusted || 0),
        total: totalNum,
        items: items.map(it => ({
          id: it.id !== undefined ? String(it.id) : '',
          name: String(it.name || 'Jewellery Item').slice(0, 120),
          qty: Math.max(1, Number(it.qty || 1)),
          price: Math.max(0, Number(it.price || 0)),
          sku: String(it.sku || '').slice(0, 60),
          img: String(it.img || '').slice(0, 500)
        })),
        createdAt: Date.now()
      };
      await patchFirestoreDoc('orders', cleanId, sanitizedOrder);
    }

    const { invoiceUrl, photoSlipUrl } = buildSignedDocUrls(cleanId);

    // 1. Dispatch Telegram Alert + signed PDF links
    try {
      const itemsListStr = items.map(i =>
        `• <b>${escapeHtml(i.name || ('Item #' + i.id))}</b> × ${Number(i.qty || 1)} — ₹${Number(i.price || 0) * Number(i.qty || 1)}`
      ).join('\n');

      const telegramText =
`🎉 <b>NEW ORDER RECEIVED — VFS JEWELS</b>

📦 <b>Order ID:</b> #${escapeHtml(cleanId)}
👤 <b>Customer:</b> ${escapeHtml(safeName)}
📞 <b>Phone:</b> +${escapeHtml(customerPhone)}
📍 <b>Address:</b> ${escapeHtml(safeAddress)}, ${escapeHtml(safeCity)} (${escapeHtml(safePincode)})
💳 <b>Payment Mode:</b> ${escapeHtml(safePaymentMethod)}
💰 <b>Total Amount:</b> ₹${totalNum}

🛍️ <b>Items Ordered:</b>
${itemsListStr || '• Jewellery Order'}

📄 <b>Attached Documents:</b>
1. Tax Invoice PDF
2. Photo Packing Slip PDF`;

      await sendTelegramMessage(telegramText, 'HTML');
      if (invoiceUrl) await sendTelegramDocumentUrl(invoiceUrl, `📄 Tax Invoice PDF — Order #${escapeHtml(cleanId)}`);
      if (photoSlipUrl) await sendTelegramDocumentUrl(photoSlipUrl, `🖼️ Packing Photo Slip PDF — Order #${escapeHtml(cleanId)}`);
    } catch (telegramErr) {
      console.warn('⚠️ Telegram notification warning:', telegramErr.message);
    }

    // 2. Attempt WhatsApp Cloud API dispatch
    const waItemsList = items.map((item, idx) =>
      `${idx + 1}. ${item.name} × ${Number(item.qty || 1)} — ₹${Number(item.price || 0) * Number(item.qty || 1)}`
    ).join('\n');

    const waDiscountSum = Number(order.couponDiscount || 0) + Number(order.walletDiscount || 0) + Number(order.advanceAdjusted || 0);
    const discountLine = waDiscountSum > 0 ? `\n💳 *Discounts / Wallet:* -₹${waDiscountSum}` : '';

    const textMessage =
`💎 *VFS JEWELS — ORDER CONFIRMED!* 💎
━━━━━━━━━━━━━━━━━━━━━━━
Hello *${safeName}*! 🎉

Your order has been received and confirmed.

🧾 *Order ID:* #${cleanId}
📅 *Date:* ${order.date || new Date().toLocaleDateString('en-IN')}
━━━━━━━━━━━━━━━━━━━━━━━
📦 *Items Ordered (${items.length || 1} Products):*
${waItemsList || '1. Jewellery Order'}
━━━━━━━━━━━━━━━━━━━━━━━
💰 *Subtotal:* ₹${subtotal}
🏷️ *GST (3% Included):* ₹${gstAmount}
🚚 *Delivery Fee:* ${shipping === 0 ? 'FREE' : '₹' + shipping}${discountLine}
━━━━━━━━━━━━━━━━━━━━━━━
✅ *Grand Total: ₹${totalNum}*
━━━━━━━━━━━━━━━━━━━━━━━

📍 *Delivery Address:*
${safeAddress}, ${safeCity} - ${safePincode}
🚛 *Carrier:* ${safeCarrier}

📄 *Tax Invoice:* ${invoiceUrl}
📸 *Photo Slip:* ${photoSlipUrl}`;

    const waResult = await sendWhatsAppMessage(customerPhone, textMessage);
    await logWhatsAppEvent({
      recipient: safeName,
      phone: customerPhone,
      type: 'Order Notification',
      orderId: `#${cleanId}`,
      status: waResult.ok ? 'SENT' : 'FAILED',
      messageId: waResult.messageId || '',
      preview: `Order #${cleanId} confirmation (₹${totalNum})`
    });

    return res.status(200).json({
      success: true,
      whatsappSent: waResult.ok,
      invoiceUrl,
      photoSlipUrl,
      message: waResult.ok
        ? `Order confirmation sent to +${customerPhone}`
        : `Order saved; WhatsApp delivery pending.`
    });
  } catch (err) {
    console.error('❌ Error in send-order-whatsapp:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
