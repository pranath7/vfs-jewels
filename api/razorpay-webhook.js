// ============================================================
//  VFS Jewels — Razorpay Webhook Handler (Vercel Serverless)
//  Exposed at https://www.vfsjewels.store/api/razorpay-webhook
// ============================================================

const crypto = require('crypto');
const {
  setCors,
  timingSafeEqualStr,
  sanitizeDocId,
  patchFirestoreDoc
} = require('../lib/vfs-server');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

module.exports.config = {
  api: {
    bodyParser: false
  }
};

function getRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        return reject(new Error('Payload too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  setCors(req, res, 'POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  try {
    const signature = req.headers['x-razorpay-signature'];
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    if (!signature) return res.status(400).json({ error: 'Missing signature' });
    if (!webhookSecret) return res.status(500).json({ error: 'Internal configuration error' });

    const rawBody = await getRawBody(req);
    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!timingSafeEqualStr(expectedSignature, signature)) {
      console.error('❌ Webhook: Cryptographic signature mismatch');
      return res.status(400).json({ error: 'Signature verification failed' });
    }

    const payload = JSON.parse(rawBody.toString('utf8'));
    const event = payload.event;
    console.log(`📬 Webhook verified. Event: ${event}`);

    if (event === 'order.paid' || event === 'payment.captured') {
      const orderEntity = payload.payload?.order?.entity || {};
      const paymentEntity = payload.payload?.payment?.entity || {};
      const receipt = String(orderEntity.receipt || '');

      if (receipt.startsWith('order_')) {
        const orderId = sanitizeDocId(receipt.slice(6));
        if (orderId) {
          const updateData = {
            status: 'paid',
            updatedAt: Date.now()
          };
          if (paymentEntity.id) updateData.razorpayPaymentId = String(paymentEntity.id);
          if (orderEntity.id) updateData.razorpayOrderId = String(orderEntity.id);

          const result = await patchFirestoreDoc('orders', orderId, updateData, Object.keys(updateData));
          if (result.ok) {
            console.log(`✅ Order ${orderId} transitioned to 'paid'.`);
          } else {
            console.error(`❌ Firestore update failed for order ${orderId}:`, result.error);
          }
        }
      }
    }

    return res.status(200).json({ status: 'ok', processed: true });
  } catch (err) {
    if (err.message === 'Payload too large') {
      return res.status(413).json({ error: 'Payload too large' });
    }
    console.error('❌ Webhook error:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
