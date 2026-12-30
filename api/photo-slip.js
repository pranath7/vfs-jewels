// ============================================================
//  VFS Jewels — PDF Photo Slip & Dispatch Manifest Generator API
//  Exposed at https://www.vfsjewels.store/api/photo-slip
// ============================================================

const PDFDocument = require('pdfkit');
const {
  setCors,
  sanitizeDocId,
  normalizePhone10,
  verifyDocToken,
  verifyFirebaseAdminToken,
  getFirestoreDoc
} = require('../lib/vfs-server');

const ALLOWED_IMAGE_HOSTS = new Set(['res.cloudinary.com']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const FALLBACK_IMAGE_URL = 'https://res.cloudinary.com/cwx4zame/image/upload/f_jpg,w_400,h_400,c_fill/v1783178917/whbmflasdurxiag7au7t.jpg';

function fmt(val) {
  return 'Rs. ' + Number(val || 0).toLocaleString('en-IN');
}

function isSafeImageUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'https:' && ALLOWED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch (e) {
    return false;
  }
}

function normalizeCloudinaryUrl(url) {
  let targetUrl = String(url || '').trim();
  if (!isSafeImageUrl(targetUrl)) return FALLBACK_IMAGE_URL;
  if (targetUrl.includes('res.cloudinary.com') && targetUrl.includes('/upload/')) {
    const parts = targetUrl.split('/upload/');
    if (!parts[1].startsWith('f_jpg,')) {
      targetUrl = `${parts[0]}/upload/f_jpg,w_400,h_400,c_fill/${parts[1]}`;
    }
  }
  return targetUrl;
}

async function fetchImageBuffer(url, redirectsLeft = 3) {
  const safeUrl = normalizeCloudinaryUrl(url);
  if (!isSafeImageUrl(safeUrl) || redirectsLeft < 0) return null;

  try {
    const res = await fetch(safeUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': 'VFS-Jewels-PDF/1.0' },
      signal: AbortSignal.timeout(5000)
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc && isSafeImageUrl(loc)) {
        return fetchImageBuffer(loc, redirectsLeft - 1);
      }
      return null;
    }
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_IMAGE_BYTES) return null;
    const arr = await res.arrayBuffer();
    if (arr.byteLength <= 100 || arr.byteLength > MAX_IMAGE_BYTES) return null;
    return Buffer.from(arr);
  } catch (e) {
    return null;
  }
}

async function createPhotoSlipPDF(order, items) {
  const imageBuffers = await Promise.all(items.map(item => fetchImageBuffer(item.img)));

  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 30 });
    const buffers = [];
    doc.on('data', b => buffers.push(b));
    doc.on('end', () => resolve(Buffer.concat(buffers)));

    const GOLD = '#D4AF37';
    const DARK = '#1A1A1A';
    const GRAY = '#666666';
    const GREEN = '#2E7D32';
    const LIGHT_GOLD_BG = '#FAF8F0';
    const PAGE_W = 595;
    const MARGIN = 30;

    function drawHeader(pg) {
      pg.rect(0, 0, PAGE_W, 10).fill(GOLD);
      pg.fillColor(DARK).fontSize(20).font('Helvetica-Bold').text('VFS JEWELS', MARGIN, 18, { continued: true });
      pg.fillColor(GOLD).text('.');
      pg.fillColor(GRAY).fontSize(8).font('Helvetica-Bold').text('OFFICIAL DISPATCH PHOTO SLIP & FULFILLMENT MANIFEST', MARGIN, 42);
    }

    drawHeader(doc);

    const cleanId = String(order.id || 'J7001').replace(/^#/, '');
    doc.rect(370, 18, 195, 32).fillAndStroke('#E8F5E9', GREEN);
    doc.fillColor(GREEN).fontSize(12).font('Helvetica-Bold').text('DISPATCH PHOTO SLIP', 375, 28, { width: 185, align: 'center' });
    doc.fillColor(DARK).fontSize(8).font('Helvetica')
      .text(`Slip ID: PS-${cleanId}   |   Order: #${cleanId}`, 370, 56)
      .text(`Date: ${order.date || new Date().toLocaleDateString('en-IN')}   |   Carrier: ${order.carrier || 'DTDC Express'}`, 370, 66);

    doc.moveTo(MARGIN, 78).lineTo(PAGE_W - MARGIN, 78).lineWidth(1.5).stroke(GOLD);

    const phone = normalizePhone10(order.phone || '');
    doc.fillColor(GRAY).fontSize(8).font('Helvetica-Bold').text('SHIP TO:', MARGIN, 86);
    doc.fillColor(DARK).fontSize(9.5).font('Helvetica-Bold').text(String(order.name || 'Valued Customer'), MARGIN, 96);
    doc.fillColor(DARK).fontSize(8).font('Helvetica')
      .text(`${order.address || ''}  ${order.city || 'Chennai'} - ${order.pincode || ''}`, MARGIN, 108)
      .text(`Phone: ${phone ? '+91 ' + phone : 'N/A'}   Status: ${String(order.status || 'CONFIRMED').toUpperCase()}`, MARGIN, 118);

    doc.moveTo(MARGIN, 130).lineTo(PAGE_W - MARGIN, 130).lineWidth(0.8).stroke('#DDDDDD');

    const CARD_W = 245;
    const CARD_H = 210;
    const IMG_SIZE = 150;
    const COL_GAP = 15;
    const COL_LEFT = MARGIN;
    const COL_RIGHT = MARGIN + CARD_W + COL_GAP;
    let y = 138;

    for (let i = 0; i < items.length; i++) {
      const isLeft = i % 2 === 0;
      const x = isLeft ? COL_LEFT : COL_RIGHT;
      if (isLeft && i > 0) y += CARD_H + 10;
      if (y + CARD_H > 790) {
        doc.addPage();
        drawHeader(doc);
        y = 56;
      }

      const item = items[i];
      const imgBuf = imageBuffers[i];
      const price = Number(item.price || 0);
      const qty = Number(item.qty || 1);
      const total = price * qty;
      const sku = String(item.sku || `ZU1-${item.id || i + 1}`);
      const name = String(item.name || 'Anti-Tarnish Jewellery');

      doc.rect(x, y, CARD_W, CARD_H).fillAndStroke('#FAFAFA', '#E8E8E8');
      doc.rect(x, y, CARD_W, 4).fill(GOLD);

      const imgX = x + (CARD_W - IMG_SIZE) / 2;
      const imgY = y + 8;
      if (imgBuf) {
        try {
          doc.image(imgBuf, imgX, imgY, { fit: [IMG_SIZE, IMG_SIZE], align: 'center', valign: 'center' });
        } catch (e) {
          doc.rect(imgX, imgY, IMG_SIZE, IMG_SIZE).fillAndStroke('#F0F0F0', GOLD);
          doc.fillColor(GRAY).fontSize(9).text('VFS JEWELS', imgX + 30, imgY + 60);
        }
      } else {
        doc.rect(imgX, imgY, IMG_SIZE, IMG_SIZE).fillAndStroke('#F0F0F0', GOLD);
        doc.fillColor(GRAY).fontSize(9).text('VFS JEWELS', imgX + 30, imgY + 60);
      }

      doc.rect(x + 4, y + 8, 20, 20).fill(GOLD);
      doc.fillColor('#fff').fontSize(9).font('Helvetica-Bold').text(String(i + 1), x + 4, y + 13, { width: 20, align: 'center' });

      const textY = imgY + IMG_SIZE + 6;
      doc.fillColor(GOLD).fontSize(8.5).font('Helvetica-Bold').text(`SKU: ${sku}`, x + 8, textY, { width: CARD_W - 16, lineBreak: false });
      doc.fillColor(DARK).fontSize(7.6).font('Helvetica').text(name, x + 8, textY + 12, { width: CARD_W - 16, lineBreak: false, ellipsis: true });

      doc.fillColor(DARK).fontSize(8).font('Helvetica')
        .text(`Qty: ${qty}`, x + 8, textY + 24, { lineBreak: false })
        .text(`Price: ${fmt(price)}`, x + 58, textY + 24, { lineBreak: false })
        .text('Total: ', x + 138, textY + 24, { continued: true, lineBreak: false });
      doc.fillColor(GOLD).font('Helvetica-Bold').text(fmt(total), { continued: false, lineBreak: false });
    }

    y += CARD_H + 15;
    if (y + 110 > 780) {
      doc.addPage();
      drawHeader(doc);
      y = 56;
    }

    const subtotal = items.reduce((s, item) => s + Number(item.price || 0) * Number(item.qty || 1), 0);
    const shipping = (order.shipping !== undefined && order.shipping !== null && order.shipping !== '') ? Number(order.shipping) : 90;
    const totalDiscounts = Number(order.couponDiscount || 0) + Number(order.walletDiscount || 0) + Number(order.advanceAdjusted || order.advanceDeducted || 0);
    const grandTotal = (order.total !== undefined && order.total !== null && order.total !== '') ? Number(order.total) : Math.max(0, subtotal + shipping - totalDiscounts);

    doc.moveTo(MARGIN, y).lineTo(PAGE_W - MARGIN, y).lineWidth(1).stroke(GOLD);
    y += 10;

    doc.rect(MARGIN, y, 250, 66).fillAndStroke(LIGHT_GOLD_BG, GOLD);
    doc.fillColor(GOLD).fontSize(8).font('Helvetica-Bold').text('PACKING & QUALITY CHECKLIST:', MARGIN + 10, y + 9, { lineBreak: false });
    doc.fillColor(DARK).fontSize(7.5).font('Helvetica')
      .text('[OK] Items Count Verified    [OK] Anti-Tarnish Bubble Wrap', MARGIN + 10, y + 24, { lineBreak: false })
      .text('[OK] GST Invoice Enclosed    [OK] Sealed Tamper-Proof Box', MARGIN + 10, y + 37, { lineBreak: false })
      .text('[OK] Product Photos Matched to Shipped Items', MARGIN + 10, y + 50, { lineBreak: false });

    const rx = 320;
    const rvX = 435;
    const rvW = 122;
    let ry = y + 4;
    const drawSumRow = (lbl, val, color = DARK, bold = false) => {
      doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
        .text(lbl, rx, ry, { width: 112, lineBreak: false })
        .text(val, rvX, ry, { width: rvW, align: 'right', lineBreak: false });
      ry += 14;
    };
    drawSumRow('Total SKUs:', String(items.length));
    drawSumRow('Subtotal:', fmt(subtotal));
    drawSumRow('Delivery:', shipping === 0 ? 'FREE' : fmt(shipping));
    if (totalDiscounts > 0) drawSumRow('Discounts / Wallet:', `-${fmt(totalDiscounts)}`, '#2E7D32', true);

    doc.moveTo(rx, ry + 2).lineTo(PAGE_W - MARGIN, ry + 2).lineWidth(1).stroke(GOLD);
    doc.fontSize(9.5).font('Helvetica-Bold').fillColor(DARK).text('GRAND TOTAL:', rx, ry + 8, { lineBreak: false });
    doc.fontSize(11).fillColor(GOLD).text(fmt(grandTotal), rvX, ry + 7, { width: rvW, align: 'right', lineBreak: false });

    // Footer placed safely inside page bottom margin (prevents blank orphan page!)
    doc.fillColor(GRAY).fontSize(7).font('Helvetica')
      .text('VFS Jewels | 42, Natwar Kurpa Complex, Sowcarpet, Chennai - 600001 | GSTIN: 33AAFVC8491A1ZX | vfsjewels.store', MARGIN, 792, { width: PAGE_W - 2 * MARGIN, align: 'center', lineBreak: false });

    doc.end();
  });
}

module.exports = async (req, res) => {
  setCors(req, res, 'GET,POST,OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const query = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const cleanId = sanitizeDocId(query.id || query.order || '');
    if (!cleanId) {
      return res.status(400).json({ error: 'Valid order ID is required' });
    }

    const orderPayload = await getFirestoreDoc('orders', cleanId);
    if (!orderPayload) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const sigValid = verifyDocToken(cleanId, query.sig);
    const admin = sigValid ? null : await verifyFirebaseAdminToken(req);
    const suppliedPhone = normalizePhone10(query.phone || '');
    const orderPhone = normalizePhone10(orderPayload.phone || '');
    const phoneMatch = suppliedPhone.length === 10 && suppliedPhone === orderPhone;

    if (!sigValid && !admin && !phoneMatch) {
      return res.status(403).json({ error: 'Access denied. Please use the photo slip link from your WhatsApp confirmation or verify your phone number.' });
    }

    const items = Array.isArray(orderPayload.items) && orderPayload.items.length > 0
      ? orderPayload.items
      : [{ name: 'Jewellery Order Item', qty: 1, price: Number(orderPayload.total || 0), sku: `ZU1-${cleanId}`, img: FALLBACK_IMAGE_URL }];

    const pdfBuffer = await createPhotoSlipPDF({
      ...orderPayload,
      id: orderPayload.id || `#${cleanId}`
    }, items);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="VFS_Photo_Slip_${cleanId}.pdf"`);
    return res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error('Error generating photo slip PDF:', err.message);
    return res.status(500).json({ error: 'Failed to generate photo slip PDF' });
  }
};
