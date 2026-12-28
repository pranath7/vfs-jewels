// ============================================================
//  VFS Jewels — Automated Courier Tracking & Delivery Sync API
//  Exposed at https://www.vfsjewels.store/api/sync-courier-status
//  Requires Admin Firebase token or CRON_SECRET Bearer token.
// ============================================================

const {
  setCors,
  sanitizeDocId,
  normalizePhoneWa,
  verifyCronOrAdminAuth,
  patchFirestoreDoc,
  listFirestoreCollection,
  sendWhatsAppMessage,
  logWhatsAppEvent
} = require('../lib/vfs-server');

const ALLOWED_STATUSES = new Set(['pending', 'paid', 'ready', 'shipped', 'delivered', 'completed', 'cancelled']);

function buildDeliveryMessage({ name, orderId, carrier, trackingId }) {
  return (
`🎉 *VFS JEWELS — ORDER DELIVERED!* 🎉
━━━━━━━━━━━━━━━━━━━━━━━
Hello *${name || 'Customer'}*! 🎉

Great news! Your order *${orderId}* has been successfully *DELIVERED*.

📦 *Carrier:* ${carrier || 'DTDC'}
🚚 *Tracking ID:* ${trackingId || 'N/A'}

We hope you love your handcrafted jewellery pieces! ✨

━━━━━━━━━━━━━━━━━━━━━━━
_Note: For any damaged or missing claim, an uninterrupted 1-take unboxing video is required._

Thank you for shopping with VFS Jewels!
🌐 https://www.vfsjewels.store`
  );
}

async function checkCourierDeliveryStatus(carrier, trackingId) {
  // Placeholder for live courier API integration (Shiprocket / Delhivery / DTDC).
  const cleanAwb = String(trackingId || '').trim().toUpperCase();
  if (cleanAwb.includes('DELIVERED') || cleanAwb.startsWith('DLV') || cleanAwb.endsWith('-D')) {
    return { isDelivered: true, statusText: 'Delivered' };
  }
  return { isDelivered: false, statusText: 'In Transit' };
}

module.exports = async (req, res) => {
  setCors(req, res, 'POST,GET,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const auth = await verifyCronOrAdminAuth(req);
  if (!auth) {
    return res.status(401).json({ error: 'Unauthorized: admin or cron token required' });
  }

  try {
    const params = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const { orderId, targetStatus = 'completed', trackingId = '', carrier = '' } = params;

    // Mode A: Specific order update
    if (orderId) {
      const cleanId = sanitizeDocId(orderId);
      if (!cleanId) return res.status(400).json({ error: 'Invalid orderId' });
      const safeStatus = String(targetStatus).toLowerCase();
      if (!ALLOWED_STATUSES.has(safeStatus)) {
        return res.status(400).json({ error: 'Invalid targetStatus' });
      }

      const updateFields = { status: safeStatus, updatedAt: Date.now() };
      if (safeStatus === 'completed' || safeStatus === 'delivered') {
        updateFields.deliveredAt = Date.now();
      }
      const dbRes = await patchFirestoreDoc('orders', cleanId, updateFields, Object.keys(updateFields));
      if (!dbRes.ok) {
        return res.status(502).json({ error: 'Failed to update order in database' });
      }

      if (safeStatus === 'completed' || safeStatus === 'delivered') {
        const customerPhone = normalizePhoneWa(params.phone || '');
        const customerName = String(params.name || 'Customer').slice(0, 100);
        if (customerPhone.length >= 10) {
          const waRes = await sendWhatsAppMessage(
            customerPhone,
            buildDeliveryMessage({ name: customerName, orderId: `#${cleanId}`, carrier, trackingId })
          );
          await logWhatsAppEvent({
            recipient: customerName,
            phone: customerPhone,
            type: 'Delivery Notification',
            orderId: `#${cleanId}`,
            status: waRes.ok ? 'SENT' : 'FAILED',
            messageId: waRes.messageId || '',
            preview: `Order #${cleanId} marked ${safeStatus.toUpperCase()}`
          });
        }
      }

      return res.status(200).json({
        success: true,
        message: `Order #${cleanId} marked as ${safeStatus}`,
        orderId: `#${cleanId}`
      });
    }

    // Mode B: Batch automated courier scan across ALL orders (paginated)
    const allOrders = await listFirestoreCollection('orders', 1000);
    const shippedOrders = allOrders.filter(o =>
      (o.status === 'shipped' || o.status === 'ready') && (o.trackingId || o.trackingNumber)
    );

    const updatedOrders = [];
    for (const order of shippedOrders) {
      const awb = order.trackingId || order.trackingNumber || '';
      const statusCheck = await checkCourierDeliveryStatus(order.carrier || 'DTDC', awb);
      if (!statusCheck.isDelivered) continue;

      const cleanId = sanitizeDocId(order._id || order.id);
      if (!cleanId) continue;
      await patchFirestoreDoc('orders', cleanId, { status: 'completed', deliveredAt: Date.now() }, ['status', 'deliveredAt']);

      const customerPhone = normalizePhoneWa(order.phone || '');
      if (customerPhone.length >= 10) {
        const waRes = await sendWhatsAppMessage(
          customerPhone,
          buildDeliveryMessage({ name: order.name, orderId: `#${cleanId}`, carrier: order.carrier || 'DTDC', trackingId: awb })
        );
        await logWhatsAppEvent({
          recipient: order.name || 'Customer',
          phone: customerPhone,
          type: 'Delivery Notification',
          orderId: `#${cleanId}`,
          status: waRes.ok ? 'SENT' : 'FAILED',
          messageId: waRes.messageId || '',
          preview: `Automated courier sync marked Order #${cleanId} DELIVERED`
        });
      }
      updatedOrders.push(`#${cleanId}`);
    }

    return res.status(200).json({
      success: true,
      scannedCount: shippedOrders.length,
      autoDeliveredOrders: updatedOrders,
      message: `Scanned ${shippedOrders.length} shipped orders. Updated ${updatedOrders.length} orders to DELIVERED.`
    });
  } catch (err) {
    console.error('❌ Error in courier sync API:', err.message);
    return res.status(500).json({ error: 'Failed to sync courier statuses' });
  }
};
