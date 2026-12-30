// ============================================================
//  VFS Jewels — Tax Invoice PDF Generator API (pdfkit)
//  Exposed at https://www.vfsjewels.store/api/invoice
//  GSTIN: 33AAFVC8491A1ZX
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

function fmt(val) {
  return 'Rs. ' + Number(val || 0).toLocaleString('en-IN');
}

function createInvoicePDF(order) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 45 });
    const buffers = [];
    doc.on('data', b => buffers.push(b));
    doc.on('end', () => resolve(Buffer.concat(buffers)));

    const GOLD = '#D4AF37';
    const DARK = '#1A1A1A';
    const GRAY = '#555555';
    const LIGHT_BG = '#FAF8F0';
    const PAGE_W = 595;
    const MARGIN = 45;
    const CONTENT_W = PAGE_W - MARGIN * 2;

    const cleanId = String(order.id || 'J7001').replace(/^#/, '');
    const displayId = `#${cleanId}`;
    const name = String(order.name || 'Valued Customer');
    const phone = normalizePhone10(order.phone || '');
    const address = String(order.address || 'Chennai, Tamil Nadu');
    const city = String(order.city || 'Chennai');
    const pincode = String(order.pincode || '');
    const date = String(order.date || new Date().toLocaleDateString('en-IN'));
    const carrier = String(order.carrier || 'DTDC Express');
    const trackingId = String(order.trackingId || `TRK${cleanId}VFS`);
    const paymentMethod = String(order.paymentMethod || 'Razorpay Online');

    const items = Array.isArray(order.items) && order.items.length
      ? order.items
      : [{ name: 'Imitation Fashion Jewellery Item', qty: 1, price: Number(order.subtotal || order.total || 0), sku: `ZU1-${cleanId}` }];

    const calculatedSubtotal = items.reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 1), 0);
    const subtotal = (order.subtotal !== undefined && order.subtotal !== null && order.subtotal !== '') ? Number(order.subtotal) : calculatedSubtotal;
    const shipping = (order.shipping !== undefined && order.shipping !== null && order.shipping !== '') ? Number(order.shipping) : 90;
    const gstTotal = (order.gstAmount !== undefined && order.gstAmount !== null && order.gstAmount !== '') ? Number(order.gstAmount) : Math.round((subtotal * 3) / 103);
    const cgst = Math.round(gstTotal / 2);
    const sgst = gstTotal - cgst;
    const couponAmount = Number(order.couponDiscount || 0);
    const walletAmount = Number(order.walletDiscount || 0);
    const advanceAmount = Number(order.advanceAdjusted || order.advanceDeducted || 0);
    const total = (order.total !== undefined && order.total !== null && order.total !== '')
      ? Number(order.total)
      : Math.max(0, subtotal + shipping - couponAmount - walletAmount - advanceAmount);

    // Header
    doc.rect(0, 0, PAGE_W, 8).fill(GOLD);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(22).text('VFS JEWELS', MARGIN, 22, { continued: true });
    doc.fillColor(GOLD).text('.');
    doc.fillColor(GRAY).font('Helvetica').fontSize(8).text('Handcrafted Premium Anti-Tarnish Imitation Jewellery', MARGIN, 48);

    doc.rect(375, 22, 175, 28).fillAndStroke(LIGHT_BG, GOLD);
    doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(13).text('TAX INVOICE', 375, 30, { width: 175, align: 'center' });

    doc.fillColor(DARK).font('Helvetica').fontSize(8)
      .text(`Invoice ID: INV-${cleanId}`, 375, 56)
      .font('Helvetica-Bold').text(`Order ID: ${displayId}`, 375, 67)
      .font('Helvetica').text(`Date: ${date}`, 375, 78)
      .fillColor('#2E7D32').font('Helvetica-Bold').text(`Payment: ${paymentMethod}`, 375, 89);

    doc.moveTo(MARGIN, 104).lineTo(PAGE_W - MARGIN, 104).lineWidth(1.5).stroke(GOLD);

    // Supplier & Customer blocks
    const infoY = 114;
    doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(7.5).text('SOLD BY (SUPPLIER):', MARGIN, infoY);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9).text('VFS Jewels Main Store', MARGIN, infoY + 11);
    doc.fillColor(DARK).font('Helvetica').fontSize(8)
      .text('42, 2nd Floor, Natwar Kurpa Complex,', MARGIN, infoY + 23)
      .text('Narayana Mudali Street, Sowcarpet,', MARGIN, infoY + 34)
      .text('Chennai, Tamil Nadu - 600001', MARGIN, infoY + 45)
      .text('Email: accounts@vfsjewels.store | Web: vfsjewels.store', MARGIN, infoY + 56);
    doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(8.5).text('GSTIN: 33AAFVC8491A1ZX', MARGIN, infoY + 68);

    doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(7.5).text('SHIP TO (CUSTOMER):', 320, infoY);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9).text(name, 320, infoY + 11, { width: 230 });
    doc.fillColor(DARK).font('Helvetica').fontSize(8)
      .text(`Address: ${address}`, 320, infoY + 23, { width: 230 })
      .text(`City: ${city}${pincode ? ' - ' + pincode : ''}`, 320, infoY + 45, { width: 230 })
      .text(`Phone: ${phone ? '+91 ' + phone : 'N/A'} | Carrier: ${carrier}`, 320, infoY + 56, { width: 230 });

    // Items table header
    let y = 204;
    const drawTableHeader = () => {
      doc.rect(MARGIN, y, CONTENT_W, 20).fillAndStroke(LIGHT_BG, GOLD);
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(8)
        .text('S.NO', MARGIN + 6, y + 6, { width: 32 })
        .text('DESCRIPTION OF GOODS & SKU', MARGIN + 42, y + 6, { width: 250 })
        .text('RATE', MARGIN + 300, y + 6, { width: 65, align: 'right' })
        .text('QTY', MARGIN + 372, y + 6, { width: 35, align: 'center' })
        .text('AMOUNT', MARGIN + 415, y + 6, { width: 82, align: 'right' });
      y += 26;
    };

    drawTableHeader();

    // Render ALL items with automatic pagination (fits up to 12 items + totals on Page 1!)
    items.forEach((item, idx) => {
      if (y + 32 > 760) {
        doc.addPage();
        doc.rect(0, 0, PAGE_W, 8).fill(GOLD);
        y = 32;
        drawTableHeader();
      }
      const rate = Number(item.price || 0);
      const qty = Number(item.qty || 1);
      const itemTotal = rate * qty;
      const itemSku = String(item.sku || `ZU1-${item.id || idx + 1}`);
      const itemName = String(item.name || 'Anti-Tarnish Jewellery Item');

      doc.fillColor(DARK).font('Helvetica').fontSize(8.2).text(String(idx + 1), MARGIN + 6, y, { width: 32 });
      doc.font('Helvetica-Bold').text(itemName, MARGIN + 42, y, { width: 255, lineBreak: false });
      doc.fillColor(GRAY).font('Helvetica').fontSize(7).text(`SKU: ${itemSku} | HSN: 7117 (Imitation Jewellery)`, MARGIN + 42, y + 10, { width: 255 });
      doc.fillColor(DARK).font('Helvetica').fontSize(8.2)
        .text(fmt(rate), MARGIN + 300, y, { width: 65, align: 'right' })
        .text(String(qty), MARGIN + 372, y, { width: 35, align: 'center' })
        .font('Helvetica-Bold').text(fmt(itemTotal), MARGIN + 415, y, { width: 82, align: 'right' });

      y += 23;
      doc.moveTo(MARGIN, y).lineTo(PAGE_W - MARGIN, y).lineWidth(0.5).stroke('#E6E6E6');
      y += 5;
    });

    // Totals block
    if (y + 150 > 745) {
      doc.addPage();
      doc.rect(0, 0, PAGE_W, 8).fill(GOLD);
      y = 40;
    }

    y += 8;
    const sumX = 315;
    const valX = 434;
    const valW = 108;
    const addTotalRow = (label, value, color = DARK, bold = false) => {
      doc.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
        .text(label, sumX, y, { width: 118 })
        .text(value, valX, y, { width: valW, align: 'right' });
      y += 14;
    };

    addTotalRow('Subtotal:', fmt(subtotal), DARK, false);
    addTotalRow('Shipping Fee:', shipping === 0 ? 'FREE' : fmt(shipping), DARK, false);
    addTotalRow('GST 3% (Inclusive):', `${fmt(gstTotal)} (Incl.)`, GRAY, false);
    doc.fillColor('#777777').font('Helvetica').fontSize(7)
      .text(`(CGST 1.5%: ${fmt(cgst)} | SGST 1.5%: ${fmt(sgst)} — Inclusive)`, sumX, y - 2, { width: 227 });
    y += 12;

    if (couponAmount > 0) addTotalRow('Coupon Discount:', `-${fmt(couponAmount)}`, '#2E7D32', true);
    if (walletAmount > 0) addTotalRow('Store Wallet Discount:', `-${fmt(walletAmount)}`, '#2E7D32', true);
    if (advanceAmount > 0) addTotalRow('Advance Paid Adjusted:', `-${fmt(advanceAmount)}`, '#2E7D32', true);

    y += 4;
    doc.rect(sumX - 8, y - 5, 243, 26).fillAndStroke(LIGHT_BG, GOLD);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9.5).text('GRAND TOTAL:', sumX, y + 3, { lineBreak: false });
    doc.fillColor(GOLD).font('Helvetica-Bold').fontSize(11).text(fmt(total), valX, y + 2, { width: valW, align: 'right', lineBreak: false });

    // Footer & Tracking reference (fixed bottom within page margins — no orphan page)
    const footerY = Math.max(y + 42, 742);
    doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(8).text('TRACKING REFERENCE', MARGIN, footerY, { lineBreak: false });
    doc.fillColor(DARK).font('Helvetica').fontSize(8.5).text(`${carrier} — ${trackingId}`, MARGIN, footerY + 12, { lineBreak: false });
    doc.fillColor('#777777').font('Helvetica').fontSize(7.2)
      .text('Declaration: This tax invoice shows the actual price of the goods described and that all particulars are true and correct. Computer-generated invoice; no signature required.', MARGIN, footerY + 30, { width: CONTENT_W, align: 'center', lineBreak: false });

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

    // Authorize: valid HMAC signature OR admin token OR matching customer phone
    const sigValid = verifyDocToken(cleanId, query.sig);
    const admin = sigValid ? null : await verifyFirebaseAdminToken(req);
    const suppliedPhone = normalizePhone10(query.phone || '');
    const orderPhone = normalizePhone10(orderPayload.phone || '');
    const phoneMatch = suppliedPhone.length === 10 && suppliedPhone === orderPhone;

    if (!sigValid && !admin && !phoneMatch) {
      return res.status(403).json({ error: 'Access denied. Please use the invoice link from your WhatsApp confirmation or verify your phone number.' });
    }

    const pdfBuffer = await createInvoicePDF({
      ...orderPayload,
      id: orderPayload.id || `#${cleanId}`
    });

    const fileName = `VFS_Jewels_Tax_Invoice_${cleanId}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    return res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error('❌ Error generating PDF tax invoice:', err.message);
    return res.status(500).json({ error: 'Failed to generate PDF tax invoice' });
  }
};
