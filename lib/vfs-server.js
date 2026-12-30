// ============================================================
//  VFS Jewels — Shared Server Utilities (Vercel Serverless)
//  Lives outside api/ so it does NOT count toward Vercel's
//  Hobby plan 12-serverless-function limit.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'vfs-jewellery';
const WHATSAPP_API_VERSION = 'v19.0';
const REGISTERED_PHONE_ID = '1306137785911069';

const ALLOWED_ORIGINS = new Set([
  'https://vfsjewels.store',
  'https://www.vfsjewels.store',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000'
]);

const DEFAULT_ADMIN_EMAILS = [
  'admin@vfsjewels.store',
  'pranath7@gmail.com',
  'jewelsvfs@gmail.com'
];

let _cachedConfig = null;
let _cachedAccessToken = null;
let _cachedTokenExpiry = 0;

function getSafeConfig() {
  if (_cachedConfig) return _cachedConfig;
  let raw = {};
  try {
    const configPath = path.join(process.cwd(), 'vfs-config.json');
    if (fs.existsSync(configPath)) {
      raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch (e) {
    raw = {};
  }
  // Never trust private secrets from public vfs-config.json; read secrets from env vars only.
  _cachedConfig = {
    firebaseApiKey: process.env.FIREBASE_WEB_API_KEY || raw.firebase?.apiKey || '',
    storeStatus: raw.storeStatus || {},
    projectId: process.env.FIREBASE_PROJECT_ID || raw.firebase?.projectId || PROJECT_ID
  };
  return _cachedConfig;
}

function getRazorpayCredentials() {
  return {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || ''
  };
}

function getWhatsAppCredentials() {
  const token = process.env.WHATSAPP_API_TOKEN || process.env.WHATSAPP_TOKEN || '';
  let phoneId = REGISTERED_PHONE_ID;
  if (process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_PHONE_ID !== '641979435655452') {
    phoneId = process.env.WHATSAPP_PHONE_ID;
  } else if (process.env.PHONE_NUMBER_ID && process.env.PHONE_NUMBER_ID !== '641979435655452') {
    phoneId = process.env.PHONE_NUMBER_ID;
  }
  return { token, phoneId };
}

function setCors(req, res, methods = 'POST,OPTIONS') {
  const origin = req.headers?.origin || '';
  const isVercelPreview = /^https:\/\/vfs-jewels[a-z0-9-]*\.vercel\.app$/i.test(origin);
  if (ALLOWED_ORIGINS.has(origin) || isVercelPreview) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', 'https://www.vfsjewels.store');
  }
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function timingSafeEqualStr(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  if (!strA || !strB) return false;
  const bufA = Buffer.from(strA, 'utf8');
  const bufB = Buffer.from(strB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeDocId(rawId) {
  const cleaned = String(rawId ?? '').replace(/^#/, '').trim();
  if (!cleaned || cleaned.length > 80) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cleaned)) return null;
  return cleaned;
}

function normalizePhone10(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

function normalizePhoneWa(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 10) return '91' + digits;
  if (digits.startsWith('0') && digits.length === 11) return '91' + digits.slice(1);
  return digits;
}

function getDocSigningSecret() {
  return (
    process.env.INVOICE_SIGNING_SECRET ||
    process.env.RAZORPAY_WEBHOOK_SECRET ||
    process.env.RAZORPAY_KEY_SECRET ||
    process.env.WHATSAPP_TOKEN ||
    ''
  );
}

function signDocToken(orderId) {
  const cleanId = sanitizeDocId(orderId);
  const secret = getDocSigningSecret();
  if (!cleanId || !secret) return '';
  return crypto
    .createHmac('sha256', secret)
    .update(`vfs_doc:${cleanId.toUpperCase()}`)
    .digest('hex')
    .slice(0, 32);
}

function verifyDocToken(orderId, token) {
  const expected = signDocToken(orderId);
  if (!expected || !token) return false;
  return timingSafeEqualStr(expected, String(token));
}

function buildSignedDocUrls(orderId) {
  const cleanId = sanitizeDocId(orderId);
  if (!cleanId) return { invoiceUrl: '', photoSlipUrl: '' };
  const sig = signDocToken(cleanId);
  const q = sig
    ? `id=${encodeURIComponent(cleanId)}&sig=${encodeURIComponent(sig)}`
    : `id=${encodeURIComponent(cleanId)}`;
  return {
    invoiceUrl: `https://www.vfsjewels.store/api/invoice?${q}`,
    photoSlipUrl: `https://www.vfsjewels.store/api/photo-slip?${q}`
  };
}

function getAdminEmails() {
  const envEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_ADMIN_EMAILS, ...envEmails]);
}

async function verifyFirebaseAdminToken(req) {
  const authHeader = req.headers?.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return null;

  const { firebaseApiKey } = getSafeConfig();
  if (!firebaseApiKey) return null;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5000)
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const user = data.users && data.users[0];
    if (!user) return null;

    let isCustomAdmin = false;
    if (user.customAttributes) {
      try {
        const attrs = JSON.parse(user.customAttributes);
        isCustomAdmin = attrs.admin === true;
      } catch (e) {}
    }
    const email = (user.email || '').toLowerCase();
    const isListedAdmin = user.emailVerified && getAdminEmails().has(email);
    if (!isCustomAdmin && !isListedAdmin) return null;

    return { uid: user.localId, email, isAdmin: true };
  } catch (e) {
    return null;
  }
}

async function verifyCronOrAdminAuth(req) {
  const authHeader = req.headers?.authorization || '';
  const cronSecret = process.env.CRON_SECRET || '';
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return { role: 'cron' };
  }
  const admin = await verifyFirebaseAdminToken(req);
  if (admin) return { role: 'admin', ...admin };
  return null;
}

// ── Optional Service Account OAuth2 Token (for locked-down Firestore rules) ──
function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function getServiceAccountAccessToken() {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawJson) return null;
  if (_cachedAccessToken && Date.now() < _cachedTokenExpiry - 60000) {
    return _cachedAccessToken;
  }
  try {
    const sa = JSON.parse(rawJson);
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64Url(JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    }));
    const unsigned = `${header}.${claims}`;
    const signature = crypto
      .createSign('RSA-SHA256')
      .update(unsigned)
      .sign(sa.private_key, 'base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${unsigned}.${signature}`,
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return null;
    const data = await res.json();
    _cachedAccessToken = data.access_token;
    _cachedTokenExpiry = Date.now() + (Number(data.expires_in || 3600) * 1000);
    return _cachedAccessToken;
  } catch (e) {
    console.warn('Service account auth warning:', e.message);
    return null;
  }
}

// ── Shared Firestore REST Helpers ──
function parseFirestoreField(field) {
  if (!field) return null;
  if (field.stringValue !== undefined) return field.stringValue;
  if (field.integerValue !== undefined) return Number(field.integerValue);
  if (field.doubleValue !== undefined) return Number(field.doubleValue);
  if (field.booleanValue !== undefined) return field.booleanValue;
  if (field.timestampValue !== undefined) return field.timestampValue;
  if (field.nullValue !== undefined) return null;
  if (field.mapValue !== undefined) {
    const out = {};
    const fields = field.mapValue.fields || {};
    for (const k of Object.keys(fields)) out[k] = parseFirestoreField(fields[k]);
    return out;
  }
  if (field.arrayValue !== undefined) {
    return (field.arrayValue.values || []).map(parseFirestoreField);
  }
  return null;
}

function parseFirestoreDoc(doc) {
  if (!doc || !doc.fields) return null;
  const obj = { _id: doc.name ? doc.name.split('/').pop() : '' };
  for (const k of Object.keys(doc.fields)) {
    obj[k] = parseFirestoreField(doc.fields[k]);
  }
  return obj;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { doubleValue: 0 };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === 'object') {
    const fields = {};
    for (const k of Object.keys(val)) {
      if (val[k] !== undefined) fields[k] = toFirestoreValue(val[k]);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const k of Object.keys(obj || {})) {
    if (obj[k] !== undefined) fields[k] = toFirestoreValue(obj[k]);
  }
  return fields;
}

async function firestoreRequest(subPath, options = {}) {
  const { projectId } = getSafeConfig();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents${subPath}`;
  const headers = { ...(options.headers || {}) };
  const token = await getServiceAccountAccessToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(8000)
  });
}

async function getFirestoreDoc(collection, docId) {
  const cleanId = sanitizeDocId(docId);
  if (!cleanId) return null;
  try {
    const res = await firestoreRequest(`/${encodeURIComponent(collection)}/${encodeURIComponent(cleanId)}`);
    if (!res.ok) return null;
    const doc = await res.json();
    return parseFirestoreDoc(doc);
  } catch (e) {
    return null;
  }
}

async function patchFirestoreDoc(collection, docId, data, updateMaskFields = null) {
  const cleanId = sanitizeDocId(docId);
  if (!cleanId) return { ok: false, error: 'Invalid document ID' };
  let query = '';
  if (Array.isArray(updateMaskFields) && updateMaskFields.length > 0) {
    query = '?' + updateMaskFields.map(f => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  }
  try {
    const res = await firestoreRequest(`/${encodeURIComponent(collection)}/${encodeURIComponent(cleanId)}${query}`, {
      method: 'PATCH',
      body: { fields: toFirestoreFields(data) }
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: errText };
    }
    return { ok: true, doc: parseFirestoreDoc(await res.json()) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function addFirestoreDoc(collection, data, docId = null) {
  const cleanId = docId ? sanitizeDocId(docId) : null;
  const query = cleanId ? `?documentId=${encodeURIComponent(cleanId)}` : '';
  try {
    const res = await firestoreRequest(`/${encodeURIComponent(collection)}${query}`, {
      method: 'POST',
      body: { fields: toFirestoreFields(data) }
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: errText };
    }
    return { ok: true, doc: parseFirestoreDoc(await res.json()) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function listFirestoreCollection(collection, maxDocs = 1000) {
  const docs = [];
  let pageToken = '';
  try {
    while (docs.length < maxDocs) {
      const pageSize = Math.min(300, maxDocs - docs.length);
      const q = `?pageSize=${pageSize}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await firestoreRequest(`/${encodeURIComponent(collection)}${q}`);
      if (!res.ok) break;
      const json = await res.json();
      for (const d of json.documents || []) {
        const parsed = parseFirestoreDoc(d);
        if (parsed) docs.push(parsed);
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
  } catch (e) {}
  return docs;
}

// ── Shared WhatsApp Cloud API Helper ──
async function sendWhatsAppMessage(toPhone, messageBody) {
  const { token, phoneId } = getWhatsAppCredentials();
  if (!token || !phoneId) {
    return { ok: false, error: 'Missing WhatsApp credentials' };
  }
  const cleanPhone = normalizePhoneWa(toPhone);
  if (!cleanPhone || cleanPhone.length < 10) {
    return { ok: false, error: 'Invalid recipient phone number' };
  }
  try {
    const res = await fetch(`https://graph.facebook.com/${WHATSAPP_API_VERSION}/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanPhone,
        type: 'text',
        text: { body: String(messageBody) }
      }),
      signal: AbortSignal.timeout(8000)
    });
    const text = await res.text();
    let parsed = {};
    try { parsed = JSON.parse(text); } catch (e) { parsed = { raw: text }; }
    if (res.ok) return { ok: true, data: parsed, messageId: parsed?.messages?.[0]?.id || '' };
    return { ok: false, status: res.status, error: parsed?.error?.message || text, parsed };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function logWhatsAppEvent(logData) {
  return addFirestoreDoc('whatsapp_logs', {
    timestamp: Date.now(),
    recipient: String(logData.recipient || 'Customer').slice(0, 100),
    phone: normalizePhoneWa(logData.phone || ''),
    type: String(logData.type || 'Notification').slice(0, 60),
    orderId: String(logData.orderId || '').slice(0, 60),
    status: String(logData.status || 'SENT').slice(0, 30),
    messageId: String(logData.messageId || '').slice(0, 120),
    preview: String(logData.preview || '').slice(0, 200)
  });
}

async function verifyRazorpaySignature(orderId, paymentId, signature) {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret) return { ok: false, error: 'Razorpay Key Secret is not configured' };
  if (!orderId || !paymentId || !signature) return { ok: false, error: 'Missing required signature parameters' };
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const valid = timingSafeEqualStr(expected, signature);
  return { ok: valid, error: valid ? null : 'Signature verification failed' };
}

async function fetchRazorpayPayment(paymentId) {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret || !paymentId) return null;
  if (!/^pay_[A-Za-z0-9]+$/.test(String(paymentId))) return null;
  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

module.exports = {
  PROJECT_ID,
  getSafeConfig,
  getRazorpayCredentials,
  getWhatsAppCredentials,
  setCors,
  escapeHtml,
  timingSafeEqualStr,
  sanitizeDocId,
  normalizePhone10,
  normalizePhoneWa,
  signDocToken,
  verifyDocToken,
  buildSignedDocUrls,
  verifyFirebaseAdminToken,
  verifyCronOrAdminAuth,
  getFirestoreDoc,
  patchFirestoreDoc,
  addFirestoreDoc,
  listFirestoreCollection,
  parseFirestoreField,
  parseFirestoreDoc,
  toFirestoreFields,
  sendWhatsAppMessage,
  logWhatsAppEvent,
  verifyRazorpaySignature,
  fetchRazorpayPayment
};
