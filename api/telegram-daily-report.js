// ============================================================
//  VFS Jewels — Telegram Daily Sales & Dispatch Executive Summary
//  Exposed at https://www.vfsjewels.store/api/telegram-daily-report
//  Gated by ENABLE_DAILY_REPORT=true and CRON_SECRET / admin auth.
// ============================================================

const {
  setCors,
  escapeHtml,
  verifyCronOrAdminAuth,
  listFirestoreCollection
} = require('../lib/vfs-server');
const { sendTelegramMessage } = require('../lib/telegram');

function toIstDateStr(input) {
  const d = input ? new Date(input) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().split('T')[0];
}

module.exports = async (req, res) => {
  setCors(req, res, 'GET,POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = await verifyCronOrAdminAuth(req);
  if (!auth) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (process.env.ENABLE_DAILY_REPORT !== 'true') {
    return res.status(200).json({
      success: true,
      message: 'Telegram daily summary report is disabled.'
    });
  }

  try {
    const dateStr = toIstDateStr(new Date());
    const [orders, wholesaleUsers] = await Promise.all([
      listFirestoreCollection('orders', 1000),
      listFirestoreCollection('wholesale_users', 1000)
    ]);

    const uniqueOrdersMap = new Map();
    for (const o of orders) {
      const cid = String(o.id || o._id || '').replace('#', '').trim().toUpperCase();
      if (cid && !uniqueOrdersMap.has(cid)) uniqueOrdersMap.set(cid, o);
    }

    let totalSalesRevenue = 0;
    let todayOrdersCount = 0;
    let todayDispatchedCount = 0;
    const productCounts = {};

    for (const order of uniqueOrdersMap.values()) {
      const orderDate = order.createdAt ? toIstDateStr(order.createdAt) : (order.date ? String(order.date).split('T')[0] : '');
      if (orderDate !== dateStr) continue;

      todayOrdersCount++;
      totalSalesRevenue += Number(order.total || order.amount || 0);
      if (order.status === 'dispatched' || order.status === 'shipped' || order.status === 'completed') {
        todayDispatchedCount++;
      }
      if (Array.isArray(order.items)) {
        for (const item of order.items) {
          const name = String(item.name || `Product #${item.id}`);
          productCounts[name] = (productCounts[name] || 0) + Number(item.qty || 1);
        }
      }
    }

    let wholesalePaymentsCount = 0;
    let wholesaleRevenue = 0;
    const seenPhones = new Set();
    for (const user of wholesaleUsers) {
      const pKey = String(user.phone || '').replace(/\D/g, '').slice(-10);
      if (pKey && seenPhones.has(pKey)) continue;
      const paidDate = user.paidAt ? toIstDateStr(user.paidAt) : '';
      if (paidDate === dateStr && user.paymentStatus === 'paid') {
        if (pKey) seenPhones.add(pKey);
        wholesalePaymentsCount++;
        wholesaleRevenue += Number(user.advancePaid || 1000);
      }
    }

    const topProductEntry = Object.entries(productCounts).sort((a, b) => b[1] - a[1])[0];
    const topProductStr = topProductEntry ? `${escapeHtml(topProductEntry[0])} (${topProductEntry[1]} pcs)` : 'N/A';

    const reportMessage =
`📊 <b>VFS JEWELS — DAILY EXECUTIVE SUMMARY REPORT</b>
📅 <b>Date:</b> ${escapeHtml(dateStr)}

🛍️ <b>Retail &amp; Wholesale Sales:</b>
• <b>Total Sales Revenue:</b> ₹${totalSalesRevenue.toLocaleString('en-IN')}
• <b>Total Orders Received:</b> ${todayOrdersCount} orders
• <b>Top Sold Product:</b> ${topProductStr}

🚚 <b>Order Fulfilment &amp; Logistics:</b>
• <b>Orders Dispatched Today:</b> ${todayDispatchedCount} orders

👑 <b>Wholesale Portal Access:</b>
• <b>Wholesale Buyers Paid Today:</b> ${wholesalePaymentsCount} member(s)
• <b>Wholesale Revenue Collected:</b> ₹${wholesaleRevenue.toLocaleString('en-IN')}

<i>✨ Live report generated automatically by VFS Bot.</i>`;

    const telegramRes = await sendTelegramMessage(reportMessage, 'HTML');

    return res.status(200).json({
      status: 'success',
      date: dateStr,
      metrics: { totalSalesRevenue, todayOrdersCount, todayDispatchedCount, wholesalePaymentsCount, wholesaleRevenue },
      telegramRes
    });
  } catch (err) {
    console.error('❌ Telegram Daily Report Error:', err.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
