// ============================================================
//  VFS Jewels — Save Live Video Slot Booking API
//  Exposed at https://www.vfsjewels.store/api/save-slot-booking
// ============================================================

const {
  setCors,
  normalizePhone10,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
  verifyFirebaseAdminToken,
  patchFirestoreDoc,
  sendWhatsAppMessage
} = require('../lib/vfs-server');

const ADMIN_PHONE = process.env.ADMIN_WHATSAPP_PHONE || '919025327860';
const EXPECTED_SLOT_FEE_INR = 500;

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const {
      name,
      phone,
      city,
      date,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = req.body || {};

    const cleanPhone = normalizePhone10(phone);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Valid 10-digit phone number is required' });
    }

    // Require either verified Razorpay payment signature OR authenticated admin
    const admin = await verifyFirebaseAdminToken(req);
    let verifiedFee = EXPECTED_SLOT_FEE_INR;
    let verifiedPaymentId = 'ADMIN_BOOKING';

    if (!admin) {
      const sigCheck = await verifyRazorpaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature);
      if (!sigCheck.ok) {
        return res.status(402).json({ error: sigCheck.error || 'Verified payment required to book a slot' });
      }
      const payment = await fetchRazorpayPayment(razorpay_payment_id);
      if (payment) {
        if (!['captured', 'authorized'].includes(payment.status)) {
          return res.status(402).json({ error: 'Slot payment has not been captured' });
        }
        const paidInr = Math.round(Number(payment.amount || 0) / 100);
        if (paidInr < EXPECTED_SLOT_FEE_INR) {
          return res.status(402).json({ error: `Slot booking fee must be at least ₹${EXPECTED_SLOT_FEE_INR}` });
        }
        verifiedFee = paidInr;
      }
      verifiedPaymentId = String(razorpay_payment_id);
    }

    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
      ? String(date)
      : new Date().toISOString().split('T')[0];
    const safeName = String(name || 'Valued Customer').trim().slice(0, 100);
    const safeCity = String(city || '').trim().slice(0, 80);
    const docId = `SLOT_${validDate}_${cleanPhone}`;

    const dbRes = await patchFirestoreDoc('live_slot_bookings', docId, {
      date: validDate,
      name: safeName,
      phone: cleanPhone,
      city: safeCity,
      slotFee: verifiedFee,
      paymentId: verifiedPaymentId,
      razorpayOrderId: razorpay_order_id ? String(razorpay_order_id) : '',
      bookedAt: Date.now()
    });

    if (!dbRes.ok) {
      console.warn('Slot booking Firestore warning:', dbRes.error);
    }

    const adminMsg =
`📹 *NEW LIVE SESSION SLOT BOOKING!*
━━━━━━━━━━━━━━━━━━━━━━━
👤 *Customer:* ${safeName}
📱 *Phone:* +91${cleanPhone}
📍 *City:* ${safeCity || 'Not specified'}
💳 *Slot Fee:* ₹${verifiedFee} (PAID ✅)
🧾 *Payment ID:* ${verifiedPaymentId}
🕒 *Session:* ${validDate} — 8:30 PM Live Preview
━━━━━━━━━━━━━━━━━━━━━━━`;

    await sendWhatsAppMessage(ADMIN_PHONE, adminMsg);

    return res.status(200).json({
      success: true,
      bookingId: docId,
      message: 'Slot booking saved and admin notified via WhatsApp'
    });
  } catch (err) {
    console.error('Error saving slot:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
