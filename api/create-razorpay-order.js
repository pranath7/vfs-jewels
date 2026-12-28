// ============================================================
//  VFS Jewels — Create Razorpay Order Serverless Function
//  Exposed at https://www.vfsjewels.store/api/create-razorpay-order
// ============================================================

const {
  getSafeConfig,
  getRazorpayCredentials,
  setCors
} = require('../lib/vfs-server');

const MIN_AMOUNT_INR = 1;
const MAX_AMOUNT_INR = 500000;

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const { amount, receipt } = req.body || {};
    const numAmount = Number(amount);

    if (!Number.isFinite(numAmount) || numAmount < MIN_AMOUNT_INR || numAmount > MAX_AMOUNT_INR) {
      return res.status(400).json({ error: `Invalid amount. Must be between ₹${MIN_AMOUNT_INR} and ₹${MAX_AMOUNT_INR.toLocaleString('en-IN')}.` });
    }

    const config = getSafeConfig();
    if (config.storeStatus && config.storeStatus.paymentsPaused) {
      return res.status(403).json({
        error: config.storeStatus.pauseNotice || 'Online payments are temporarily paused.'
      });
    }

    const { keyId, keySecret } = getRazorpayCredentials();
    if (!keyId || !keySecret) {
      return res.status(500).json({ error: 'Razorpay credentials not configured' });
    }

    // Always convert rupee amount to paise (fixes previous >= 10000 billing bug)
    const amountPaise = Math.round(numAmount * 100);
    const safeReceipt = String(receipt || `receipt_${Date.now()}`).replace(/[^A-Za-z0-9_#-]/g, '').slice(0, 40);
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${auth}`
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: safeReceipt
      }),
      signal: AbortSignal.timeout(8000)
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.error?.description || 'Failed to create Razorpay order' });
    }

    return res.status(200).json({ ...data, keyId });
  } catch (err) {
    console.error('❌ Error creating Razorpay order:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
