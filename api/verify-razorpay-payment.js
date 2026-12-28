// ============================================================
//  VFS Jewels — Verify Razorpay Signature Serverless Function
//  Exposed at https://www.vfsjewels.store/api/verify-razorpay-payment
// ============================================================

const {
  setCors,
  normalizePhone10,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
  getFirestoreDoc,
  patchFirestoreDoc
} = require('../lib/vfs-server');

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      purpose,
      phone
    } = req.body || {};

    const sigCheck = await verifyRazorpaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature);
    if (!sigCheck.ok) {
      const status = sigCheck.error === 'Razorpay Key Secret is not configured' ? 500 : 400;
      return res.status(status).json({ status: 'failed', verified: false, error: sigCheck.error });
    }

    // Fetch authoritative payment amount/status directly from Razorpay API
    const payment = await fetchRazorpayPayment(razorpay_payment_id);
    if (payment && payment.order_id && payment.order_id !== razorpay_order_id) {
      return res.status(400).json({ status: 'failed', verified: false, error: 'Payment does not match order' });
    }
    if (payment && !['captured', 'authorized'].includes(payment.status)) {
      return res.status(400).json({ status: 'failed', verified: false, error: `Payment not completed (${payment.status})` });
    }

    const verifiedAmountInr = payment ? Math.round(Number(payment.amount || 0) / 100) : null;
    const cleanPhone = normalizePhone10(phone || payment?.contact || '');

    // ── Automated Wholesale Unlock (ONLY when explicitly wholesale & amount verified) ──
    let wholesaleUnlocked = false;
    let newWalletBalance = null;
    if (purpose === 'wholesale_unlock' && cleanPhone.length === 10) {
      if (verifiedAmountInr === null || verifiedAmountInr < 500) {
        return res.status(400).json({
          status: 'failed',
          verified: false,
          error: 'Insufficient verified payment amount for wholesale unlock.'
        });
      }

      const now = Date.now();
      const existingWallet = await getFirestoreDoc('wallet_credits', cleanPhone);
      const alreadyCredited = existingWallet && existingWallet.lastPaymentId === razorpay_payment_id;
      const currentBal = Number(existingWallet?.balance || 0);
      newWalletBalance = alreadyCredited ? currentBal : currentBal + verifiedAmountInr;

      const userPayload = {
        unlocked: true,
        paymentStatus: 'paid',
        advancePaid: verifiedAmountInr,
        walletBalance: newWalletBalance,
        razorpayPaymentId: razorpay_payment_id,
        razorpayOrderId: razorpay_order_id,
        phone: cleanPhone,
        paidAt: now,
        unlockedAt: now,
        updatedAt: now
      };

      const docKeys = [cleanPhone, `phone_${cleanPhone}`, `91${cleanPhone}`];
      const patchResults = await Promise.all(
        docKeys.map(k => patchFirestoreDoc('wholesale_users', k, userPayload))
      );

      if (!alreadyCredited) {
        await patchFirestoreDoc('wallet_credits', cleanPhone, {
          phone: cleanPhone,
          balance: newWalletBalance,
          lastPaymentId: razorpay_payment_id,
          updatedAt: now
        });
      }

      wholesaleUnlocked = patchResults.some(r => r.ok);
    }

    return res.status(200).json({
      status: 'success',
      verified: true,
      amount: verifiedAmountInr,
      wholesaleUnlocked,
      walletBalance: newWalletBalance
    });
  } catch (err) {
    console.error('❌ Error verifying Razorpay signature:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
