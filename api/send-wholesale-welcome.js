// ============================================================
//  VFS Jewels — Wholesale Registration WhatsApp Welcome API
//  Exposed at https://www.vfsjewels.store/api/send-wholesale-welcome
// ============================================================

const {
  setCors,
  escapeHtml,
  normalizePhone10,
  normalizePhoneWa,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
  verifyFirebaseAdminToken,
  getFirestoreDoc,
  patchFirestoreDoc,
  addFirestoreDoc,
  sendWhatsAppMessage
} = require('../lib/vfs-server');
const { sendTelegramMessage } = require('../lib/telegram');

const ADMIN_PHONE = process.env.ADMIN_WHATSAPP_PHONE || '919025327860';
const DEFAULT_PORTAL_FEE_INR = 1000;

async function saveWholesaleUser({ name, businessName, phone, address, email, isPaid, verifiedFee, razorpayPaymentId }) {
  const cleanPhone = normalizePhone10(phone);
  const now = Date.now();

  const userFields = {
    name,
    businessName,
    shopName: businessName,
    phone: cleanPhone,
    address,
    email,
    registeredAt: now,
    updatedAt: now,
    type: 'wholesale'
  };

  // Only set privileged payment/unlock fields when server-verified!
  if (isPaid) {
    userFields.unlocked = true;
    userFields.paymentStatus = 'paid';
    userFields.advancePaid = verifiedFee;
    userFields.paidAt = now;
    userFields.unlockedAt = now;
    if (razorpayPaymentId) userFields.razorpayPaymentId = razorpayPaymentId;
  } else {
    const existing = await getFirestoreDoc('wholesale_users', cleanPhone);
    if (!existing) {
      userFields.unlocked = false;
      userFields.paymentStatus = 'pending';
      userFields.advancePaid = 0;
    }
  }

  const maskKeys = Object.keys(userFields);
  const docVariants = [cleanPhone, `phone_${cleanPhone}`, `91${cleanPhone}`];
  await Promise.all(docVariants.map(docId => patchFirestoreDoc('wholesale_users', docId, userFields, maskKeys)));

  const logDocId = `REG_${cleanPhone}_${now}`;
  await addFirestoreDoc('wholesale_registrations', { ...userFields, loggedAt: now }, logDocId);

  // Idempotent wallet credit only for verified payments
  if (isPaid && verifiedFee > 0) {
    const walletDoc = await getFirestoreDoc('wallet_credits', cleanPhone);
    const alreadyCredited = walletDoc && razorpayPaymentId && walletDoc.lastPaymentId === razorpayPaymentId;
    if (!alreadyCredited) {
      const nextBal = Number(walletDoc?.balance || 0) + verifiedFee;
      await patchFirestoreDoc('wallet_credits', cleanPhone, {
        phone: cleanPhone,
        balance: nextBal,
        lastPaymentId: razorpayPaymentId || '',
        updatedAt: now
      });
    }
  }
}

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const body = req.body || {};
    const cleanPhone = normalizePhone10(body.phone || '');
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Valid 10-digit phone number is required' });
    }

    const displayName = String(body.name || 'Valued Reseller').trim().slice(0, 100);
    const displayBiz = String(body.businessName || body.shopName || 'Your Business').trim().slice(0, 120);
    const safeAddress = String(body.address || '').trim().slice(0, 300);
    const safeEmail = String(body.email || '').trim().slice(0, 120);

    // NEVER trust client-supplied paymentStatus / advancePaid!
    // Mark as paid ONLY if verified via Razorpay signature + API, existing server record, or admin token.
    let isPaid = false;
    let verifiedFee = 0;
    let paymentId = String(body.razorpayPaymentId || body.razorpay_payment_id || '').trim();
    const orderId = String(body.razorpayOrderId || body.razorpay_order_id || '').trim();
    const signature = String(body.razorpaySignature || body.razorpay_signature || '').trim();

    const admin = await verifyFirebaseAdminToken(req);
    if (admin && body.paymentStatus === 'paid') {
      isPaid = true;
      verifiedFee = Number(body.advancePaid) || DEFAULT_PORTAL_FEE_INR;
    } else if (orderId && paymentId && signature) {
      const sigCheck = await verifyRazorpaySignature(orderId, paymentId, signature);
      if (sigCheck.ok) {
        const payment = await fetchRazorpayPayment(paymentId);
        if (payment && ['captured', 'authorized'].includes(payment.status)) {
          verifiedFee = Math.round(Number(payment.amount || 0) / 100);
          isPaid = verifiedFee >= 500;
        }
      }
    } else {
      const existing = await getFirestoreDoc('wholesale_users', cleanPhone);
      if (existing && existing.paymentStatus === 'paid' && existing.unlocked === true) {
        isPaid = true;
        verifiedFee = Number(existing.advancePaid || DEFAULT_PORTAL_FEE_INR);
        paymentId = paymentId || existing.razorpayPaymentId || '';
      }
    }

    // Single save call (fixes previous double-save bug that overwrote paid users to pending!)
    await saveWholesaleUser({
      name: displayName,
      businessName: displayBiz,
      phone: cleanPhone,
      address: safeAddress,
      email: safeEmail,
      isPaid,
      verifiedFee,
      razorpayPaymentId: paymentId
    });

    const waRecipient = normalizePhoneWa(cleanPhone);

    const welcomeMsg = isPaid ?
`💼 *VFS JEWELS — WHOLESALE PORTAL ACTIVATED!* 💼
━━━━━━━━━━━━━━━━━━━━━━━
🎉 Congratulations, *${displayName}*!

Your wholesale portal payment is *CONFIRMED* and your Business Club membership is now *ACTIVE*!

✅ *Business:* ${displayBiz}
💳 *Payment ID:* ${paymentId || 'Verified'}
📱 *Registered Phone:* +91${cleanPhone}

━━━━━━━━━━━━━━━━━━━━━━━
🏷️ *Your Wholesale Benefits (NOW UNLOCKED):*
• Up to 40% off retail prices
• Direct factory wholesale rates
• Anti-Tarnish premium collection
• Priority dispatch from Sowcarpet

🛍️ Start shopping at wholesale prices now:
👉 https://www.vfsjewels.store/wholesale.html

📞 *Dedicated Wholesale Support:*
+91 98407 57363 (Mon–Sat, 9 AM–8 PM)

Welcome to the VFS Jewels Business Club! 💎
━━━━━━━━━━━━━━━━━━━━━━━`
:
`💼 *VFS JEWELS — WHOLESALE PORTAL* 💼
━━━━━━━━━━━━━━━━━━━━━━━
Welcome, *${displayName}*! 🎉

Your Wholesale Business Club registration for *${displayBiz}* has been received successfully.

✅ *Next Step:* Complete the ₹${DEFAULT_PORTAL_FEE_INR.toLocaleString('en-IN')} portal advance payment to unlock exclusive reseller prices (100% credited to your wallet).

━━━━━━━━━━━━━━━━━━━━━━━
🏪 *VFS Jewels Wholesale Benefits:*
• Up to 40% off retail prices
• Direct factory wholesale rates
• Anti-Tarnish premium collection
• Priority dispatch from Sowcarpet

📞 *Dedicated Wholesale Support:*
+91 98407 57363 (Mon–Sat, 9 AM–8 PM)

🌐 https://www.vfsjewels.store

Thank you for choosing VFS Jewels! 💎
━━━━━━━━━━━━━━━━━━━━━━━`;

    const adminMsg =
`🔔 *${isPaid ? 'NEW WHOLESALE MEMBER PAID!' : 'NEW WHOLESALE REGISTRATION'}*
━━━━━━━━━━━━━━━━━━━━━━━
👤 *Name:* ${displayName}
🏪 *Business:* ${displayBiz}
📱 *Phone:* +91${cleanPhone}
📧 *Email:* ${safeEmail || 'Not provided'}
📍 *Address:* ${safeAddress || 'Not provided'}
💳 *Payment:* ${isPaid ? `PAID ✅ (₹${verifiedFee}) | ID: ${paymentId}` : `PENDING — Awaiting ₹${DEFAULT_PORTAL_FEE_INR.toLocaleString('en-IN')}`}
🕐 *Time:* ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
━━━━━━━━━━━━━━━━━━━━━━━`;

    const [welcomeResult, adminResult] = await Promise.allSettled([
      sendWhatsAppMessage(waRecipient, welcomeMsg),
      sendWhatsAppMessage(ADMIN_PHONE, adminMsg)
    ]);

    const telegramText =
`👑 <b>${isPaid ? 'NEW WHOLESALE MEMBER PAID! 💰' : 'NEW WHOLESALE REGISTRATION 📝'}</b>

👤 <b>Name:</b> ${escapeHtml(displayName)}
🏪 <b>Business:</b> ${escapeHtml(displayBiz)}
📱 <b>Phone:</b> +91${escapeHtml(cleanPhone)}
📧 <b>Email:</b> ${escapeHtml(safeEmail || 'Not provided')}
📍 <b>Address:</b> ${escapeHtml(safeAddress || 'Not provided')}
💳 <b>Payment Status:</b> ${isPaid ? `PAID ✅ (₹${verifiedFee}) | Txn: ${escapeHtml(paymentId || 'Verified')}` : 'PENDING'}`;

    await sendTelegramMessage(telegramText, 'HTML').catch(() => {});

    return res.status(200).json({
      success: true,
      firestoreSynced: true,
      isPaid,
      phone: `+91${cleanPhone}`,
      welcomeMessageId: welcomeResult.value?.messageId || null,
      adminAlertId: adminResult.value?.messageId || null
    });
  } catch (err) {
    console.error('Wholesale welcome error:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
