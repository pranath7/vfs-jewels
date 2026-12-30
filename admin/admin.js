/* =========================================================
   VFS Jewels — Admin Portal Logic
   ========================================================= */

// ── Helpers ──
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const fmt = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN');
const escapeHtml = (str) => {
  if (typeof str !== 'string') return str === undefined || str === null ? '' : String(str);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

const openWhatsAppChat = (phone, text) => {
  let cleanPhone = (phone || '').replace(/\D/g, '');
  if (cleanPhone.length === 10) {
    cleanPhone = '91' + cleanPhone;
  } else if (cleanPhone.startsWith('0') && cleanPhone.length === 11) {
    cleanPhone = '91' + cleanPhone.slice(1);
  }
  const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
  const win = window.open(waUrl, '_blank');
  if (!win || win.closed || typeof win.closed === 'undefined') {
    window.location.href = waUrl;
  }
};

// ── Default Storefront Catalog ──
let DEFAULT_PRODUCTS = [];

async function initAdminCatalog() {
  try {
    localStorage.removeItem('vfs_products');
    localStorage.removeItem('vfs_custom_products');
    
    // Auto-purge demo category and sync blacklist
    let custom = JSON.parse(localStorage.getItem('vfs_custom_categories') || '[]');
    if (Array.isArray(custom)) {
      custom = custom.filter(c => String(c).trim().toLowerCase() !== 'demo');
      localStorage.setItem('vfs_custom_categories', JSON.stringify(custom));
    }
    let del = JSON.parse(localStorage.getItem('vfs_deleted_categories') || '[]');
    if (!del.map(d => String(d).toLowerCase()).includes('demo')) {
      del.push('demo');
      localStorage.setItem('vfs_deleted_categories', JSON.stringify(del));
    }
  } catch (e) {}

  try {
    const res = await fetch('../vfs-products.json?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        DEFAULT_PRODUCTS = data;
      }
    }
  } catch (e) {
    console.error("⚠️ VFS Admin: Failed to load default products JSON.", e);
  }
}

// ── Cloud Persistence & File Upload wrappers ──
window.VFS_CLOUD_ACTIVE = false;
window.VFS_CONFIG = {
  firebase: null,
  cloudinary: null
};
window.VFS_PRODUCTS_CACHE = [];
window.VFS_STOCK_CACHE = {};

const ADMIN_ALLOWED_EMAILS = new Set([
  'admin@vfsjewels.store',
  'pranath7@gmail.com',
  'jewelsvfs@gmail.com'
]);

window.handleAdminGoogleSignIn = async function() {
  const errorMsg = $('#loginErrorMsg');
  const btn = $('#btnAdminGoogleSignIn');
  if (errorMsg) errorMsg.textContent = '';
  if (!window.VFS_CLOUD_ACTIVE || !window.firebase || !firebase.auth) {
    if (errorMsg) errorMsg.textContent = 'Firebase Auth is not initialized.';
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = '0.7';
  }
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await firebase.auth().signInWithPopup(provider);
    adminToast('Signed in with Google! 🔑');
  } catch (err) {
    if (err.code === 'auth/popup-blocked' || err.code === 'auth/cancelled-popup-request') {
      try {
        const provider = new firebase.auth.GoogleAuthProvider();
        await firebase.auth().signInWithRedirect(provider);
        return;
      } catch (redirErr) {
        if (errorMsg) errorMsg.textContent = redirErr.message || 'Google Sign-In failed.';
      }
    } else if (err.code !== 'auth/popup-closed-by-user') {
      if (errorMsg) errorMsg.textContent = err.message || 'Google Sign-In failed.';
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = '1';
    }
  }
};

async function getAdminAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  try {
    const user = window.firebase && firebase.auth ? firebase.auth().currentUser : null;
    if (user) {
      const token = await user.getIdToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;
    }
  } catch (e) {}
  return headers;
}

const safeHref = (url) => {
  const s = String(url || '').trim();
  return /^https?:\/\//i.test(s) ? escapeHtml(s) : '#';
};

async function initCloudConfig() {
  try {
    const res = await fetch('../vfs-config.json');
    if (res.ok) {
      const config = await res.json();
      if (config.firebase && config.firebase.apiKey && !config.firebase.apiKey.startsWith("YOUR_")) {
        window.VFS_CONFIG = config;
        firebase.initializeApp(config.firebase);
        window.db = firebase.firestore();
        window.VFS_CLOUD_ACTIVE = true;
        initAuthListener();
        return;
      }
    }
  } catch (e) {
    console.warn("⚠️ VFS Admin Cloud: Failed to initialize config.", e);
  }
  showAuthRequiredError('Unable to load Firebase security configuration. Admin access is locked for safety.');
}

function showAuthRequiredError(message) {
  window.VFS_CLOUD_ACTIVE = false;
  const loginPanel = $('#loginPanel');
  const adminLayout = $('#adminLayout');
  const errorMsg = $('#loginErrorMsg');
  if (loginPanel) loginPanel.style.display = 'flex';
  if (adminLayout) adminLayout.style.display = 'none';
  if (errorMsg) errorMsg.textContent = message;
}

function initAuthListener() {
  firebase.auth().onAuthStateChanged(async (user) => {
    if (user) {
      let isAuthorizedAdmin = false;
      try {
        const tokenRes = await user.getIdTokenResult();
        const email = String(user.email || '').toLowerCase();
        isAuthorizedAdmin =
          tokenRes.claims?.admin === true ||
          (user.emailVerified && ADMIN_ALLOWED_EMAILS.has(email));
      } catch (e) {}

      if (!isAuthorizedAdmin) {
        const errorMsg = $('#loginErrorMsg');
        await firebase.auth().signOut().catch(() => {});
        if (errorMsg) errorMsg.textContent = 'Access denied: this account does not have admin privileges.';
        $('#loginPanel').style.display = 'flex';
        $('#adminLayout').style.display = 'none';
        return;
      }

      $('#loginPanel').style.display = 'none';
      $('#adminLayout').style.display = 'block';
      await refreshCloudData();
    } else {
      $('#loginPanel').style.display = 'flex';
      $('#adminLayout').style.display = 'none';
    }
  });
}

window.handleLoginSubmit = async function(event) {
  event.preventDefault();
  let email = $('#loginEmail').value.trim();
  const password = $('#loginPassword').value;
  
  // If the user typed a plain username without an @ symbol, append the default domain
  if (email && !email.includes('@')) {
    email = `${email}@vfsjewels.store`;
  }
  const errorMsg = $('#loginErrorMsg');
  const loginCard = $('.login-card');
  const btn = $('#btnLoginSubmit');
  
  errorMsg.textContent = '';
  loginCard.classList.remove('shake');
  
  if (!email || !password) {
    errorMsg.textContent = 'Please fill out all fields.';
    return;
  }
  
  btn.disabled = true;
  btn.textContent = 'Signing In...';
  
  try {
    await firebase.auth().signInWithEmailAndPassword(email, password);
    adminToast('Signed in successfully! 🔑');
  } catch (err) {
    console.error("Login failed:", err);
    loginCard.classList.add('shake');
    errorMsg.textContent = err.message || 'Invalid email or password.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign In';
  }
};

window.logoutAdmin = async function() {
  if (!confirm('Are you sure you want to log out of the Admin panel?')) return;
  try {
    if (window.VFS_CLOUD_ACTIVE) {
      await firebase.auth().signOut();
    } else {
      adminToast('Logged out (LocalStorage Mode).');
    }
  } catch (err) {
    console.error("Logout failed:", err);
    adminToast('Logout failed.', 'error');
  }
};

async function refreshCloudData() {
  // 1. Always start with the live JSON catalog as the base
  try {
    const res = await fetch('../vfs-products.json?t=' + Date.now());
    if (res.ok) {
      const jsonProducts = await res.json();
      if (Array.isArray(jsonProducts) && jsonProducts.length > 0) {
        window.VFS_PRODUCTS_CACHE = jsonProducts;
        DEFAULT_PRODUCTS = jsonProducts;
      }
    }
  } catch (e) {
    console.warn("⚠️ VFS Admin: Could not load vfs-products.json", e);
  }

  // 2. If Firestore is active, merge any cloud-stored products on top
  if (window.VFS_CLOUD_ACTIVE) {
    try {
      let dbProducts = await window.VFS_DB.getProducts();
      if (dbProducts && dbProducts.length > 0) {
        dbProducts = dbProducts.filter(p => {
          const isDemo = String(p.cat || p.category || '').trim().toLowerCase() === 'demo';
          if (isDemo && window.VFS_DB && typeof window.VFS_DB.deleteProduct === 'function') {
            window.VFS_DB.deleteProduct(p.id).catch(() => {});
          }
          return !isDemo;
        });
        const prodMap = new Map();
        window.VFS_PRODUCTS_CACHE.forEach(p => prodMap.set(String(p.id), p));
        dbProducts.forEach(p => {
          const idKey = String(p.id || p.sku || '');
          if (idKey) {
            const existing = prodMap.get(idKey) || {};
            prodMap.set(idKey, { ...existing, ...p, id: existing.id !== undefined ? existing.id : p.id });
          }
        });
        window.VFS_PRODUCTS_CACHE = Array.from(prodMap.values());
      }
    } catch (e) {
      console.warn("⚠️ VFS Admin: Firestore product sync failed", e);
    }
  }
window.setCloudSyncBadge = function(state, text) {
  const el = document.getElementById('cloudSyncBadge');
  if (!el) return;
  const styles = {
    synced:  { bg: '#064e3b', fg: '#6ee7b7', label: text || '● Cloud Synced' },
    syncing: { bg: '#78350f', fg: '#fcd34d', label: text || '● Syncing...' },
    error:   { bg: '#7f1d1d', fg: '#fca5a5', label: text || '● Sync Error' },
    offline: { bg: '#374151', fg: '#d1d5db', label: text || '● Offline' }
  };
  const s = styles[state] || styles.offline;
  el.style.background = s.bg;
  el.style.color = s.fg;
  el.textContent = s.label;
};

  window.VFS_STOCK_CACHE = {};
  if (Array.isArray(window.VFS_PRODUCTS_CACHE)) {
    for (const p of window.VFS_PRODUCTS_CACHE) {
      const s = (p.stock !== undefined && p.stock !== null) ? Number(p.stock) : 0;
      window.VFS_STOCK_CACHE[p.id] = s;
      window.VFS_STOCK_CACHE[String(p.id)] = s;
    }
  }
  // Single batched preload of product_stock (replaces 280 individual doc reads!)
  if (window.VFS_CLOUD_ACTIVE && window.db) {
    try {
      const stockSnap = await window.db.collection('product_stock').get();
      stockSnap.forEach(doc => {
        const d = doc.data();
        if (d && d.stock !== undefined && !isNaN(Number(d.stock))) {
          const val = Number(d.stock);
          window.VFS_STOCK_CACHE[doc.id] = val;
          if (!isNaN(Number(doc.id))) window.VFS_STOCK_CACHE[Number(doc.id)] = val;
          const prod = (window.VFS_PRODUCTS_CACHE || []).find(p => String(p.id) === String(doc.id));
          if (prod) prod.stock = val;
        }
      });
      window.setCloudSyncBadge('synced', '● Live Cloud Synced');
    } catch (e) {
      console.warn('⚠️ VFS Admin: Bulk stock preload warning', e);
      window.setCloudSyncBadge('error', '● Stock Sync Error');
    }
  }

  if (typeof loadDashboard === 'function') {
    loadDashboard();
  }
  if (typeof renderSearchCatalog === 'function') {
    renderSearchCatalog();
  }
  setupRealtimeAdminProductsListener();
  setupRealtimeAdminStockListener();
  setupRealtimeAdminCategoriesListener();
  if (typeof renderAdminCategoryChips === 'function') {
    renderAdminCategoryChips();
  }
}

window._vfsAdminStockListenerActive = false;
function setupRealtimeAdminStockListener() {
  if (!window.db || window._vfsAdminStockListenerActive) return;
  window._vfsAdminStockListenerActive = true;
  try {
    window.db.collection('product_stock').onSnapshot(snapshot => {
      if (!snapshot) return;
      let changed = false;
      snapshot.docChanges().forEach(change => {
        const data = change.doc.data();
        if (!data || data.stock === undefined) return;
        const pId = String(change.doc.id);
        const val = Number(data.stock);
        if (isNaN(val)) return;
        if (window.VFS_STOCK_CACHE[pId] !== val) changed = true;
        window.VFS_STOCK_CACHE[pId] = val;
        if (!isNaN(Number(pId))) window.VFS_STOCK_CACHE[Number(pId)] = val;
        const prod = (window.VFS_PRODUCTS_CACHE || []).find(p => String(p.id) === pId);
        if (prod && prod.stock !== val) {
          prod.stock = val;
          changed = true;
        }
      });
      window.setCloudSyncBadge('synced', '● Live Cloud Synced');
      if (changed) {
        const activeEdit = document.querySelector('.prod-edit-mode[style*="flex"]');
        if (!activeEdit && typeof renderSearchCatalog === 'function') {
          renderSearchCatalog();
        }
      }
    }, err => {
      console.warn('Admin stock snapshot warning:', err);
      window.setCloudSyncBadge('error', '● Sync Error');
    });
  } catch (e) {}
}

window._vfsAdminProductsListenerActive = false;
function setupRealtimeAdminProductsListener() {
  if (!window.db || window._vfsAdminProductsListenerActive) return;
  window._vfsAdminProductsListenerActive = true;
  try {
    window.db.collection('products').onSnapshot(snapshot => {
      if (!snapshot) return;
      let hasChanges = false;
      const prodMap = new Map();
      (window.VFS_PRODUCTS_CACHE || []).forEach(p => prodMap.set(String(p.id), p));

      snapshot.docChanges().forEach(change => {
        const data = change.doc.data();
        if (!data) return;
        const pId = String(data.id !== undefined ? data.id : change.doc.id);
        if (change.type === 'removed') {
          if (prodMap.has(pId)) {
            prodMap.delete(pId);
            hasChanges = true;
          }
        } else {
          const existing = prodMap.get(pId) || {};
          const numId = !isNaN(Number(pId)) ? Number(pId) : pId;
          const merged = { ...existing, ...data, id: existing.id !== undefined ? existing.id : numId };
          prodMap.set(pId, merged);
          hasChanges = true;
          if (data.stock !== undefined && data.stock !== null) {
            const s = Number(data.stock);
            window.VFS_STOCK_CACHE[pId] = s;
            window.VFS_STOCK_CACHE[numId] = s;
          }
        }
      });

      if (hasChanges) {
        window.VFS_PRODUCTS_CACHE = Array.from(prodMap.values());
        try {
          localStorage.setItem('vfs_custom_products', JSON.stringify(window.VFS_PRODUCTS_CACHE));
        } catch(e) {}
        // Only re-render if user is not actively editing a card
        const activeEdit = document.querySelector('.prod-edit-mode[style*="flex"]');
        if (!activeEdit && typeof renderSearchCatalog === 'function') {
          renderSearchCatalog();
        }
      }
    }, err => {
      console.warn("Admin Firestore products snapshot note:", err);
    });
  } catch(e) {
    console.warn("Error attaching realtime admin products listener:", e);
  }
}

// Call config initialization asynchronously after loading defaults
(async () => {
  await initAdminCatalog();
  await initCloudConfig();
})();

window.uploadToCloudinary = async function(file) {
  if (!window.VFS_CONFIG.cloudinary || !window.VFS_CONFIG.cloudinary.cloudName || window.VFS_CONFIG.cloudinary.cloudName.startsWith("YOUR_")) {
    throw new Error("Cloudinary not configured");
  }
  const cloudName = window.VFS_CONFIG.cloudinary.cloudName;
  const preset = window.VFS_CONFIG.cloudinary.uploadPreset;
  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', preset);
  
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/upload`, {
    method: 'POST',
    body: formData
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error?.message || "Upload failed");
  }
  const data = await res.json();
  return data.secure_url;
};

window.VFS_DB = {
  // ── Customer Wallet & Store Credit ──
  getCustomerWalletBalance: async function(phone) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length !== 10) return 0;
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const doc = await window.db.collection('wallet_credits').doc(cleanPhone).get();
        if (doc.exists) {
          const val = doc.data().balance;
          return val !== undefined ? Number(val) : 0;
        }
        const userDoc = await window.db.collection('wholesale_users').doc(cleanPhone).get();
        if (userDoc.exists && userDoc.data().walletBalance !== undefined) {
          return Number(userDoc.data().walletBalance) || 0;
        }
      } catch(e) {
        console.error("Firestore wallet read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_wallet_credits');
    const creditsMap = local ? JSON.parse(local) : {};
    return Number(creditsMap[cleanPhone] || 0);
  },

  saveWalletBalance: async function(phone, balance) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length !== 10) return;
    const numBal = Math.max(0, Number(balance) || 0);
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('wallet_credits').doc(cleanPhone).set({
          phone: cleanPhone,
          balance: numBal,
          updatedAt: Date.now()
        }, { merge: true });
        await window.db.collection('wholesale_users').doc(cleanPhone).set({ walletBalance: numBal }, { merge: true });
        await window.db.collection('wholesale_users').doc('phone_' + cleanPhone).set({ walletBalance: numBal }, { merge: true });
        await window.db.collection('wholesale_users').doc('91' + cleanPhone).set({ walletBalance: numBal }, { merge: true });
        return;
      } catch(e) {
        console.error("Firestore wallet write error:", e);
      }
    }
    const local = localStorage.getItem('vfs_wallet_credits');
    const creditsMap = local ? JSON.parse(local) : {};
    creditsMap[cleanPhone] = numBal;
    localStorage.setItem('vfs_wallet_credits', JSON.stringify(creditsMap));
  },

  getWalletCredits: async function() {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const snap = await window.db.collection('wallet_credits').get();
        const map = {};
        snap.forEach(doc => {
          map[doc.id] = doc.data().balance || 0;
        });
        return map;
      } catch(e) {
        console.error("Firestore wallet credits read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_wallet_credits');
    return local ? JSON.parse(local) : {};
  },

  // ── Orders ──
  getOrders: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('orders').get();
        const ordersMap = new Map();
        const duplicatesToClean = [];

        snap.forEach(doc => {
          const docId = doc.id;
          const data = doc.data() || {};
          const rawId = data.id || docId;
          const cleanId = String(rawId).replace('#', '').trim().toUpperCase();
          if (!cleanId) return;

          const normalized = { ...data, id: '#' + cleanId };

          if (!ordersMap.has(cleanId)) {
            ordersMap.set(cleanId, {
              order: normalized,
              docsFound: [docId]
            });
          } else {
            const entry = ordersMap.get(cleanId);
            entry.docsFound.push(docId);

            // Status hierarchy so progress (paid/shipped) is never overridden by a stale doc
            const statusPriority = { 'completed': 6, 'dispatched': 5, 'shipped': 5, 'ready': 4, 'preparing': 3, 'paid': 2, 'confirmed': 2, 'processing': 2, 'unpaid': 1, 'cancelled': 0 };
            const existingPriority = statusPriority[entry.order.status?.toLowerCase()] || 0;
            const newPriority = statusPriority[normalized.status?.toLowerCase()] || 0;
            const bestStatus = newPriority >= existingPriority ? (normalized.status || entry.order.status) : entry.order.status;

            entry.order = {
              ...entry.order,
              ...normalized,
              status: bestStatus,
              id: '#' + cleanId
            };
          }
        });

        // Auto-cleanup legacy duplicate '#...' docs in Firestore
        ordersMap.forEach((entry) => {
          if (entry.docsFound.length > 1) {
            entry.docsFound.forEach(did => {
              if (did.startsWith('#')) {
                duplicatesToClean.push(did);
              }
            });
          }
        });

        if (duplicatesToClean.length > 0) {
          duplicatesToClean.forEach(dupId => {
            window.db.collection('orders').doc(dupId).delete().catch(() => {});
          });
        }

        return Array.from(ordersMap.values()).map(e => e.order);
      } catch(e) {
        console.error("Firestore read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_orders');
    if (!local) return [];
    try {
      const list = JSON.parse(local);
      const ordersMap = new Map();
      list.forEach(o => {
        const cleanId = String(o.id || '').replace('#', '').trim().toUpperCase();
        if (cleanId && !ordersMap.has(cleanId)) {
          ordersMap.set(cleanId, { ...o, id: '#' + cleanId });
        }
      });
      return Array.from(ordersMap.values());
    } catch(e) {
      return [];
    }
  },
  
  saveOrder: async function(order) {
    const cleanId = String(order.id || '').replace('#', '').trim();
    const normalizedOrder = { ...order, id: '#' + cleanId };
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('orders').doc(cleanId).set(normalizedOrder);
        window.db.collection('orders').doc('#' + cleanId).delete().catch(() => {});
        return;
      } catch(e) {
        console.error("Firestore write error:", e);
      }
    }
    const local = localStorage.getItem('vfs_orders');
    let list = local ? JSON.parse(local) : [];
    const idx = list.findIndex(o => String(o.id).replace('#', '').trim().toUpperCase() === cleanId.toUpperCase());
    if (idx !== -1) {
      list[idx] = normalizedOrder;
    } else {
      list.push(normalizedOrder);
    }
    localStorage.setItem('vfs_orders', JSON.stringify(list));
  },

  updateOrder: async function(orderId, updates) {
    const cleanId = String(orderId).replace('#', '').trim();
    const hashId = '#' + cleanId;

    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('orders').doc(cleanId).set(updates, { merge: true });
        window.db.collection('orders').doc(hashId).delete().catch(() => {});
      } catch(e) {
        console.error("Firestore update error:", e);
      }
    }
    const local = localStorage.getItem('vfs_orders');
    if (local) {
      const list = JSON.parse(local);
      const idx = list.findIndex(o => String(o.id).replace('#', '').trim().toUpperCase() === cleanId.toUpperCase());
      if (idx !== -1) {
        list[idx] = { ...list[idx], ...updates };
        localStorage.setItem('vfs_orders', JSON.stringify(list));
      }
    }
  },

  // ── Returns ──
  getReturns: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('returns').get();
        const returns = [];
        snap.forEach(doc => {
          returns.push(doc.data());
        });
        return returns;
      } catch(e) {
        console.error("Firestore read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_returns');
    return local ? JSON.parse(local) : [];
  },

  saveReturn: async function(retObj) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('returns').doc(retObj.id).set(retObj);
        return;
      } catch(e) {
        console.error("Firestore write error:", e);
      }
    }
    const local = localStorage.getItem('vfs_returns');
    let list = local ? JSON.parse(local) : [];
    list.push(retObj);
    localStorage.setItem('vfs_returns', JSON.stringify(list));
  },

  updateReturn: async function(retId, updates) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('returns').doc(retId).update(updates);
        return;
      } catch(e) {
        console.error("Firestore update error:", e);
      }
    }
    const local = localStorage.getItem('vfs_returns');
    if (local) {
      const list = JSON.parse(local);
      const idx = list.findIndex(r => r.id === retId);
      if (idx !== -1) {
        list[idx] = { ...list[idx], ...updates };
        localStorage.setItem('vfs_returns', JSON.stringify(list));
      }
    }
  },

  // ── Reviews ──
  getReviews: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('reviews').get();
        const reviews = [];
        snap.forEach(doc => {
          reviews.push(doc.data());
        });
        return reviews;
      } catch(e) {
        console.error("Firestore read reviews error:", e);
      }
    }
    const local = localStorage.getItem('vfs_reviews');
    return local ? JSON.parse(local) : [];
  },

  saveReview: async function(review) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('reviews').doc(review.id).set(review);
        return;
      } catch(e) {
        console.error("Firestore write review error:", e);
      }
    }
    const local = localStorage.getItem('vfs_reviews');
    let list = local ? JSON.parse(local) : [];
    list.push(review);
    localStorage.setItem('vfs_reviews', JSON.stringify(list));
  },

  updateReview: async function(reviewId, updates) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('reviews').doc(reviewId).update(updates);
        return;
      } catch(e) {
        console.error("Firestore update review error:", e);
      }
    }
    const local = localStorage.getItem('vfs_reviews');
    if (local) {
      const list = JSON.parse(local);
      const idx = list.findIndex(r => r.id === reviewId);
      if (idx !== -1) {
        list[idx] = { ...list[idx], ...updates };
        localStorage.setItem('vfs_reviews', JSON.stringify(list));
      }
    }
  },

  // ── Wallet Credits ──
  getWalletCredits: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('wallet_credits').get();
        const credits = {};
        snap.forEach(doc => {
          credits[doc.id] = doc.data().balance || 0;
        });
        return credits;
      } catch(e) {
        console.error("Firestore read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_customer_credits');
    return local ? JSON.parse(local) : {};
  },

  saveWalletBalance: async function(phone, balance) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('wallet_credits').doc(phone).set({ balance: balance });
        return;
      } catch(e) {
        console.error("Firestore write error:", e);
      }
    }
    const local = localStorage.getItem('vfs_customer_credits');
    let credits = local ? JSON.parse(local) : {};
    credits[phone] = balance;
    localStorage.setItem('vfs_customer_credits', JSON.stringify(credits));
  },

  // ── Catalog Products ──
  getProducts: async function() {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const snap = await window.db.collection('products').get();
        const products = [];
        snap.forEach(doc => {
          const d = doc.data() || {};
          products.push({ ...d, id: d.id !== undefined ? d.id : (isNaN(Number(doc.id)) ? doc.id : Number(doc.id)) });
        });
        if (products.length > 0) return products;
      } catch(e) {
        console.error("Firestore read products error:", e);
      }
    }
    const local = localStorage.getItem('vfs_custom_products');
    return local ? JSON.parse(local) : null;
  },

  saveProduct: async function(product) {
    if (!product || product.id === undefined) return;
    const idStr = String(product.id);
    const cleanProduct = JSON.parse(JSON.stringify(product));
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('products').doc(idStr).set(cleanProduct, { merge: true });
        console.log(`🔥 Firestore: Product ${idStr} saved successfully.`);
      } catch(e) {
        console.error("Firestore write product error:", e);
        throw e;
      }
    }
    try {
      const local = localStorage.getItem('vfs_custom_products');
      let list = local ? JSON.parse(local) : [];
      const idx = list.findIndex(p => String(p.id) === idStr || String(p.sku) === idStr);
      if (idx !== -1) {
        list[idx] = { ...list[idx], ...cleanProduct };
      } else {
        list.push(cleanProduct);
      }
      localStorage.setItem('vfs_custom_products', JSON.stringify(list));
      localStorage.setItem('vfs_products', JSON.stringify(list));
    } catch(e) {}
  },

  saveProductsList: async function(productsList) {
    if (!Array.isArray(productsList) || productsList.length === 0) return;
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const batchSize = 400;
        for (let i = 0; i < productsList.length; i += batchSize) {
          const batch = window.db.batch();
          const chunk = productsList.slice(i, i + batchSize);
          chunk.forEach(p => {
            const cleanP = JSON.parse(JSON.stringify(p));
            const ref = window.db.collection('products').doc(String(p.id));
            batch.set(ref, cleanP, { merge: true });
          });
          await batch.commit();
        }
        console.log(`🔥 Firestore: Batched saved ${productsList.length} products.`);
      } catch(e) {
        console.error("Firestore write products error:", e);
        if (window.setCloudSyncBadge) window.setCloudSyncBadge('error', '● Sync Failed');
        throw e;
      }
    }
    try {
      localStorage.setItem('vfs_custom_products', JSON.stringify(productsList));
      localStorage.setItem('vfs_products', JSON.stringify(productsList));
    } catch(e) {}
  },

  deleteProduct: async function(productId) {
    const idStr = String(productId);
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('products').doc(idStr).delete();
        await window.db.collection('product_stock').doc(idStr).delete().catch(() => {});
        console.log(`🔥 Firestore: Product ${idStr} deleted.`);
      } catch(e) {
        console.error("Firestore delete product error:", e);
      }
    }
    try {
      const stored = localStorage.getItem('vfs_custom_products') || localStorage.getItem('vfs_products');
      if (stored) {
        const list = JSON.parse(stored);
        const filtered = list.filter(p => String(p.id) !== idStr && String(p.sku) !== idStr);
        localStorage.setItem('vfs_custom_products', JSON.stringify(filtered));
        localStorage.setItem('vfs_products', JSON.stringify(filtered));
      }
    } catch(e) {}
  },

  // ── Customers (Wholesale) ──
  getCustomers: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('wholesale_users').get();
        const customers = [];
        snap.forEach(doc => customers.push({ id: doc.id, ...doc.data() }));
        return customers;
      } catch(e) {
        console.error("Firestore read customers error:", e);
      }
    }
    const local = localStorage.getItem('vfs_wholesale_users');
    return local ? Object.values(JSON.parse(local)) : [];
  },

  // ── Banners ──
  getBanners: async function() {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const snap = await window.db.collection('banners').get();
        const list = [];
        snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
        if (list.length > 0) {
          list.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
          return list;
        }
      } catch(e) {
        console.warn("Firestore read banners error:", e);
      }
    }
    // Direct REST API fallback
    try {
      const res = await fetch('https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/banners');
      if (res.ok) {
        const data = await res.json();
        if (data.documents && data.documents.length > 0) {
          const list = data.documents.map(d => {
            const f = d.fields || {};
            return {
              id: f.id?.stringValue || d.name.split('/').pop(),
              url: f.url?.stringValue || '',
              link: f.link?.stringValue || '#categories',
              createdAt: Number(f.createdAt?.integerValue || 0)
            };
          }).filter(b => b.url);
          list.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
          if (list.length > 0) return list;
        }
      }
    } catch(err) {}

    const local = localStorage.getItem('vfs_banners');
    return local ? JSON.parse(local) : [];
  },

  saveBanner: async function(banner) {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('banners').doc(banner.id).set(banner);
      } catch(e) {
        console.warn("Firestore write banner error:", e);
      }
    }
    try {
      await fetch(`https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/banners/${banner.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: banner.id },
            url: { stringValue: banner.url },
            link: { stringValue: banner.link || '#categories' },
            createdAt: { integerValue: String(banner.createdAt || Date.now()) }
          }
        })
      });
    } catch(err) {}

    const local = localStorage.getItem('vfs_banners');
    let list = local ? JSON.parse(local) : [];
    list.unshift(banner);
    localStorage.setItem('vfs_banners', JSON.stringify(list));
  },

  deleteBanner: async function(bannerId) {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('banners').doc(bannerId).delete();
      } catch(e) {
        console.warn("Firestore delete banner error:", e);
      }
    }
    try {
      await fetch(`https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/banners/${bannerId}`, {
        method: 'DELETE'
      });
    } catch(err) {}

    const local = localStorage.getItem('vfs_banners');
    const list = local ? JSON.parse(local) : [];
    const filtered = list.filter(b => b.id !== bannerId);
    localStorage.setItem('vfs_banners', JSON.stringify(filtered));
  },

  // ── Product Stock ──
  getProductStock: async function(productId) {
    const idStr = String(productId);
    if (window.VFS_STOCK_CACHE && window.VFS_STOCK_CACHE[idStr] !== undefined) {
      return Number(window.VFS_STOCK_CACHE[idStr]);
    }
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const doc = await window.db.collection('product_stock').doc(idStr).get();
        if (doc.exists && doc.data().stock !== undefined) {
          return Number(doc.data().stock);
        }
      } catch(e) {
        console.error("Firestore read stock error:", e);
      }
    }
    const local = localStorage.getItem('vfs_product_stock');
    const stockMap = local ? JSON.parse(local) : {};
    if (stockMap[idStr] !== undefined) {
      return Number(stockMap[idStr]);
    }
    return 0;
  },

  saveProductStock: async function(productId, stock) {
    const idStr = String(productId);
    const numStock = isNaN(parseInt(stock, 10)) ? 0 : Math.max(0, parseInt(stock, 10));
    if (window.VFS_STOCK_CACHE) {
      window.VFS_STOCK_CACHE[idStr] = numStock;
      window.VFS_STOCK_CACHE[productId] = numStock;
    }
    const cachedProd = (window.VFS_PRODUCTS_CACHE || []).find(p => String(p.id) === idStr);
    if (cachedProd) cachedProd.stock = numStock;

    if (!window.VFS_OOS_TIMESTAMPS) {
      try {
        window.VFS_OOS_TIMESTAMPS = JSON.parse(localStorage.getItem('vfs_oos_tracker') || '{}');
      } catch(e) { window.VFS_OOS_TIMESTAMPS = {}; }
    }
    let oosTimestamp = null;
    if (numStock <= 0) {
      oosTimestamp = window.VFS_OOS_TIMESTAMPS[idStr] || Date.now();
      window.VFS_OOS_TIMESTAMPS[idStr] = oosTimestamp;
      window.VFS_OOS_TIMESTAMPS[productId] = oosTimestamp;
    } else {
      delete window.VFS_OOS_TIMESTAMPS[idStr];
      delete window.VFS_OOS_TIMESTAMPS[productId];
    }
    try {
      localStorage.setItem('vfs_oos_tracker', JSON.stringify(window.VFS_OOS_TIMESTAMPS));
    } catch(e) {}

    if (window.VFS_CLOUD_ACTIVE && window.db) {
      if (window.setCloudSyncBadge) window.setCloudSyncBadge('syncing', '● Saving Stock...');
      try {
        // Atomic dual-write to BOTH product_stock/{id} AND products/{id} for instant sync across all views!
        const batch = window.db.batch();
        const stockPayload = { stock: numStock, outOfStockSince: oosTimestamp, updatedAt: Date.now() };
        batch.set(window.db.collection('product_stock').doc(idStr), stockPayload, { merge: true });
        batch.set(window.db.collection('products').doc(idStr), stockPayload, { merge: true });
        await batch.commit();
        if (window.setCloudSyncBadge) window.setCloudSyncBadge('synced', '● Live Cloud Synced');
      } catch(e) {
        console.error("Firestore write stock error:", e);
        if (window.setCloudSyncBadge) window.setCloudSyncBadge('error', '● Stock Save Failed');
        throw e;
      }
    }
    try {
      const local = localStorage.getItem('vfs_product_stock');
      const stockMap = local ? JSON.parse(local) : {};
      stockMap[idStr] = numStock;
      localStorage.setItem('vfs_product_stock', JSON.stringify(stockMap));
    } catch(e) {}
  },

  // ── Instagram Reels / Settings ──
  getSettings: async function(key) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const doc = await window.db.collection('settings').doc(key).get();
        if (doc.exists) {
          return doc.data();
        }
      } catch(e) {
        console.error("Firestore read settings error:", e);
      }
    }
    const local = localStorage.getItem(`vfs_settings_${key}`);
    if (local) return JSON.parse(local);
    if (key === 'instagram_reels') {
      return {
        url: "https://www.instagram.com/reel/Daknu-qjf7H/\nhttps://www.instagram.com/reel/DaiC9WnmIro/\nhttps://www.instagram.com/reel/DafeIfeldGR/"
      };
    }
    return null;
  },

  saveSettings: async function(key, data) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('settings').doc(key).set(data);
        return;
      } catch(e) {
        console.error("Firestore write settings error:", e);
      }
    }
    localStorage.setItem(`vfs_settings_${key}`, JSON.stringify(data));
  }
};

function getAdminCatalog() {
  if (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0) {
    return window.VFS_PRODUCTS_CACHE;
  }
  const stored = localStorage.getItem('vfs_products');
  let defaults = [];
  if (stored) {
    try { defaults = JSON.parse(stored); } catch(e) {}
  }
  if (!defaults.length) {
    defaults = DEFAULT_PRODUCTS.map((p, idx) => ({
      ...p,
      sku: p.sku || `SN-${String(idx + 1).padStart(4, '0')}`
    }));
    localStorage.setItem('vfs_products', JSON.stringify(defaults));
  }
  window.VFS_PRODUCTS_CACHE = defaults;
  return defaults;
}

function getImgSrc(path) {
  if (!path) return '';
  if (path.startsWith('data:')) return path;
  if (path.startsWith('assets/')) return '../' + path;
  return path;
}

// ── SKU Generator (SN-XXXX) ──
function generateSKU(offset = 0) {
  const catalog = getAdminCatalog();
  let maxNum = 12; // default products are 1 to 12
  catalog.forEach(p => {
    if (p.sku && typeof p.sku === 'string' && p.sku.startsWith('SN-')) {
      const num = parseInt(p.sku.replace('SN-', ''));
      if (!isNaN(num) && num > maxNum && num < 10000) maxNum = num;
    }
  });
  const next = maxNum + 1 + offset;
  return 'SN-' + String(next).padStart(4, '0');
}

// ── Search & Group Catalog Products ──
window.searchProduct = function() {
  renderSearchCatalog();
};

window.renderSearchCatalog = async function() {
  const query = ($('#productSearchInput').value || '').trim().toLowerCase();
  const resultBox = $('#productSearchResult');
  if (!resultBox) return;
  
  const products = getAdminCatalog();
  let matches = products;
  
  if (query) {
    matches = products.filter(p =>
      (p.sku && p.sku.toLowerCase().includes(query)) ||
      (p.name && p.name.toLowerCase().includes(query)) ||
      (p.cat && p.cat.toLowerCase().includes(query))
    );
  }
  
  if (matches.length === 0) {
    resultBox.innerHTML = `<p class="search-placeholder" style="color:var(--color-danger)">❌ No products found for "${escapeHtml(query)}"</p>`;
    return;
  }
  
  // Parallel load stock levels for all matched products
  const stockPromises = matches.map(async (p) => {
    if (window.VFS_STOCK_CACHE[p.id] === undefined) {
      window.VFS_STOCK_CACHE[p.id] = await window.VFS_DB.getProductStock(p.id);
    }
  });
  await Promise.all(stockPromises);
  
  // Group by category
  const categories = {};
  matches.forEach(p => {
    const catName = p.cat ? p.cat.toLowerCase() : 'uncategorized';
    if (!categories[catName]) categories[catName] = [];
    categories[catName].push(p);
  });
  
  let html = '';
  for (const [catName, list] of Object.entries(categories)) {
    html += `
      <div class="category-group-section" style="margin-bottom: 24px;">
        <h3 style="color: var(--color-secondary); font-size: 1.45rem; text-transform: uppercase; margin-bottom: 12px; border-bottom: 1px solid var(--color-border); padding-bottom: 6px; font-family: var(--font-heading);">${catName} (${list.length})</h3>
        <div class="category-products-list">
          ${list.map(p => {
            const stockVal = (window.VFS_STOCK_CACHE[p.id] !== undefined ? window.VFS_STOCK_CACHE[p.id] : (window.VFS_STOCK_CACHE[String(p.id)] !== undefined ? window.VFS_STOCK_CACHE[String(p.id)] : (p.stock !== undefined ? p.stock : 0)));
            const wsPriceVal = p.wholesalePrice || Math.round(p.price * 0.6);
            const moqVal = p.moq || 1;
            
            let stockStatusHtml = `<strong style="color:${stockVal > 0 ? '#27ae60' : '#e74c3c'};">${stockVal > 0 ? stockVal + ' left' : 'Out of Stock'}</strong>`;
            if (stockVal <= 0) {
              const oosTracker = window.VFS_OOS_TIMESTAMPS || {};
              const oosSince = p.outOfStockSince || oosTracker[String(p.id)] || oosTracker[p.id];
              if (oosSince) {
                const daysElapsed = Math.floor((Date.now() - Number(oosSince)) / (1000 * 60 * 60 * 24));
                if (daysElapsed >= 7) {
                  stockStatusHtml += ` <span style="background:#7f1d1d; color:#fca5a5; font-size:1rem; padding:2px 6px; border-radius:4px; font-weight:800; margin-left:4px;">Faded Off (7+ days OOS)</span>`;
                } else {
                  stockStatusHtml += ` <span style="background:#451a03; color:#fcd34d; font-size:1rem; padding:2px 6px; border-radius:4px; font-weight:700; margin-left:4px;">OOS (${7 - daysElapsed}d left before fade)</span>`;
                }
              }
            }
            
            return `
              <div class="product-manager-card" id="prodCard_${p.id}">
                <!-- View Mode -->
                <div class="prod-view-mode" id="viewMode_${p.id}">
                  <img src="${safeHref(getImgSrc(p.img))}" alt="${escapeHtml(p.name)}" class="prod-img" onerror="this.style.display='none'">
                  <div class="prod-details">
                    <span class="prod-sku">${escapeHtml(p.sku || 'No SKU')}</span>
                    <h4 class="prod-title">${escapeHtml(p.name)}</h4>
                    <p class="prod-meta" style="line-height:1.4; font-size:1.15rem;">
                      ${escapeHtml((p.cat || 'uncategorized').toUpperCase())}<br>
                      Retail: <strong>${fmt(p.price)}</strong> &bull; 
                      Wholesale: <strong>${fmt(wsPriceVal)}</strong><br>
                      MOQ: <strong>${moqVal} pcs</strong> &bull; 
                      Stock: ${stockStatusHtml}
                    </p>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
                      <button type="button" onclick="quickAdjustStock('${escapeHtml(p.id)}', -1)" style="background:#374151;color:#fff;border:none;border-radius:4px;padding:4px 10px;font-size:1rem;font-weight:700;cursor:pointer;">−1</button>
                      <button type="button" onclick="quickAdjustStock('${escapeHtml(p.id)}', 1)" style="background:#065f46;color:#fff;border:none;border-radius:4px;padding:4px 10px;font-size:1rem;font-weight:700;cursor:pointer;">+1</button>
                      <button type="button" onclick="quickAdjustStock('${escapeHtml(p.id)}', 5)" style="background:#047857;color:#fff;border:none;border-radius:4px;padding:4px 10px;font-size:1rem;font-weight:700;cursor:pointer;">+5</button>
                      <button type="button" onclick="quickAdjustStock('${escapeHtml(p.id)}', 10)" style="background:#D4AF37;color:#111;border:none;border-radius:4px;padding:4px 10px;font-size:1rem;font-weight:800;cursor:pointer;">+10</button>
                    </div>
                  </div>
                  <div class="prod-actions">
                    <button class="btn-card-secondary" onclick="editProductInline('${p.id}')">Edit</button>
                    <button class="btn-card-danger" onclick="deleteProductFromCatalog('${p.id}')">Delete</button>
                  </div>
                </div>
                <!-- Edit Mode -->
                <div class="prod-edit-mode" id="editMode_${p.id}" style="display:none;">
                  <div class="edit-fields">
                    <div class="edit-group">
                      <label>Product Title</label>
                      <input type="text" id="editTitle_${escapeHtml(p.id)}" value="${escapeHtml(p.name)}">
                    </div>
                    <div class="edit-group">
                      <label>Retail Price (₹)</label>
                      <input type="number" id="editPrice_${p.id}" value="${p.price}">
                    </div>
                    <div class="edit-group">
                      <label>Wholesale Price (₹)</label>
                      <input type="number" id="editWsPrice_${p.id}" value="${wsPriceVal}">
                    </div>
                    <div class="edit-group">
                      <label>MOQ</label>
                      <input type="number" id="editMoq_${p.id}" value="${moqVal}">
                    </div>
                    <div class="edit-group">
                      <label>Stock</label>
                      <input type="number" id="editStock_${p.id}" value="${stockVal}">
                    </div>
                    <div class="edit-group">
                      <label>Category</label>
                      <select id="editCat_${p.id}">
                        ${window.getCategoryOptionsHtml ? window.getCategoryOptionsHtml(p.cat) : `<option value="${p.cat}">${p.cat}</option>`}
                      </select>
                    </div>
                    <div class="edit-group">
                      <label>Featured Tag / Section</label>
                      <select id="editBadge_${p.id}">
                        <option value="" ${!p.badge ? 'selected' : ''}>None (Standard)</option>
                        <option value="Best Seller" ${p.badge === 'Best Seller' ? 'selected' : ''}>🔥 Best Seller</option>
                        <option value="New Arrival" ${p.badge === 'New Arrival' ? 'selected' : ''}>✨ New Arrival</option>
                        <option value="Offer Stock" ${p.badge === 'Offer Stock' || p.badge === 'Sale' ? 'selected' : ''}>🏷️ Offer Stock / Sale</option>
                        <option value="Featured" ${p.badge === 'Featured' ? 'selected' : ''}>⭐ Featured</option>
                      </select>
                    </div>
                  </div>
                  <div class="edit-actions" style="margin-top: 12px;">
                    <button class="btn-card-primary" onclick="saveProductInline('${p.id}')">Save</button>
                    <button class="btn-card-secondary" onclick="cancelEditInline('${p.id}')">Cancel</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }
  
  resultBox.innerHTML = html;
};

window.quickAdjustStock = async function(id, delta) {
  const idStr = String(id);
  const prod = (window.VFS_PRODUCTS_CACHE || []).find(p => String(p.id) === idStr);
  const cur = window.VFS_STOCK_CACHE[idStr] !== undefined
    ? Number(window.VFS_STOCK_CACHE[idStr])
    : Number(prod?.stock || 0);
  const next = Math.max(0, cur + Number(delta));
  try {
    await window.VFS_DB.saveProductStock(idStr, next);
    adminToast(`Stock updated to ${next} & synced live! ⚡`);
    renderSearchCatalog();
  } catch (err) {
    adminToast('Cloud stock sync failed: ' + err.message, 'error');
  }
};

window.editProductInline = function(id) {
  const viewMode = document.getElementById(`viewMode_${id}`);
  const editMode = document.getElementById(`editMode_${id}`);
  if (viewMode && editMode) {
    viewMode.style.display = 'none';
    editMode.style.display = 'flex';
  }
};

window.cancelEditInline = function(id) {
  const viewMode = document.getElementById(`viewMode_${id}`);
  const editMode = document.getElementById(`editMode_${id}`);
  if (viewMode && editMode) {
    viewMode.style.display = 'flex';
    editMode.style.display = 'none';
  }
};

window.saveProductInline = async function(id) {
  const editContainer = document.getElementById(`editMode_${id}`);
  const saveBtn = editContainer ? editContainer.querySelector('.btn-card-primary') : null;
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
  }

  try {
    const newName = document.getElementById(`editTitle_${id}`).value.trim();
    const newPrice = parseFloat(document.getElementById(`editPrice_${id}`).value);
    const newWsPrice = parseFloat(document.getElementById(`editWsPrice_${id}`).value);
    const newMoq = parseInt(document.getElementById(`editMoq_${id}`).value) || 1;
    const rawStock = document.getElementById(`editStock_${id}`).value;
    const newStock = isNaN(parseInt(rawStock)) ? 0 : parseInt(rawStock);
    const newCat = document.getElementById(`editCat_${id}`).value;
    const newBadge = document.getElementById(`editBadge_${id}`) ? document.getElementById(`editBadge_${id}`).value : '';
    
    if (!newName || isNaN(newPrice) || isNaN(newWsPrice)) {
      adminToast('Please fill out all fields correctly!', 'error');
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save'; }
      return;
    }
    
    let products = (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0)
      ? window.VFS_PRODUCTS_CACHE
      : getAdminCatalog();

    let index = products.findIndex(p => String(p.id) === String(id) || String(p.sku) === String(id));

    if (index === -1) {
      products = [...getAdminCatalog()];
      index = products.findIndex(p => String(p.id) === String(id) || String(p.sku) === String(id));
    }
    
    if (index !== -1) {
      products[index].name = newName;
      products[index].price = newPrice;
      products[index].mrp = newPrice;
      products[index].wholesalePrice = newWsPrice;
      products[index].moq = newMoq;
      products[index].stock = newStock;
      products[index].cat = newCat;
      products[index].badge = newBadge;
      
      // Update local memory and cache INSTANTLY
      window.VFS_PRODUCTS_CACHE = products;
      window.VFS_STOCK_CACHE[id] = newStock;
      window.VFS_STOCK_CACHE[String(id)] = newStock;
      
      try {
        localStorage.setItem('vfs_custom_products', JSON.stringify(products));
      } catch(e) {}

      // Cloud Save — Await both to ensure reliable persistence to Firestore
      try {
        await window.VFS_DB.saveProduct(products[index]);
        await window.VFS_DB.saveProductStock(id, newStock);
        adminToast('Product updated & synced to website! 🌸');
      } catch(cloudErr) {
        console.warn("Cloud save warning:", cloudErr);
        adminToast('Updated locally (Cloud sync failed)', 'warning');
      }
      renderSearchCatalog();
    } else {
      adminToast('Product not found in catalog cache!', 'error');
    }
  } catch (err) {
    console.error("Error saving product inline:", err);
    adminToast("Failed to save product: " + err.message, "error");
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  }
};

window.deleteProductFromCatalog = async function(id) {
  if (!confirm('Are you sure you want to delete this product from the catalog?')) return;
  
  // 1. Remove element from DOM INSTANTLY
  const cardElement = document.getElementById(`prodCard_${id}`) || document.querySelector(`[data-product-id="${id}"]`);
  if (cardElement) {
    cardElement.remove();
  }

  // 2. Filter cache instantly
  let products = (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0)
    ? window.VFS_PRODUCTS_CACHE
    : getAdminCatalog();

  const idStr = String(id);
  const filtered = products.filter(p => String(p.id) !== idStr && String(p.sku) !== idStr);
  
  delete window.VFS_STOCK_CACHE[id];
  delete window.VFS_STOCK_CACHE[idStr];
  
  window.VFS_PRODUCTS_CACHE = filtered;
  if (Array.isArray(DEFAULT_PRODUCTS)) {
    DEFAULT_PRODUCTS = DEFAULT_PRODUCTS.filter(p => String(p.id) !== idStr && String(p.sku) !== idStr);
  }
  try {
    localStorage.setItem('vfs_custom_products', JSON.stringify(filtered));
    localStorage.setItem('vfs_products', JSON.stringify(filtered));
  } catch(e) {}

  adminToast('Product deleted instantly! 🗑️');
  renderSearchCatalog();
  if (typeof window.renderAdminCategoryChips === 'function') {
    window.renderAdminCategoryChips();
  }

  // 3. Cloud Deletion
  await window.VFS_DB.deleteProduct(id);
};


// ── State ──
let activeTab = 'paid';
let activeScanOrderId = null;
let scannerStream = null;
let uploadedFilesData = []; // holds { name, base64 } objects
let currentWizardMode = null; // 'gallery' or 'split'

// ── Toasts ──
function adminToast(msg, type = 'success') {
  const box = $('#adminToastBox');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px;">
      <path d="m9 12 2 2 4-4"/><circle cx="12" cy="12" r="10"/>
    </svg>
    <span>${msg}</span>
  `;
  box.appendChild(t);
  requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 400);
  }, 2800);
}

// ── Unified Tab Switching ──
function switchAdminTab(targetTab) {
  if (!targetTab) return;
  activeTab = targetTab;
  
  $$('.bottom-nav-btn').forEach(b => {
    if (b.dataset.tab === targetTab) {
      b.classList.add('active');
    } else {
      b.classList.remove('active');
    }
  });
  
  $$('.tab-panel').forEach(p => {
    p.classList.remove('active');
    p.style.display = '';
  });
  
  // Map targetTab to correct panel ID
  let panelId = `panel${targetTab.charAt(0).toUpperCase() + targetTab.slice(1)}`;
  const panelEl = $(`#${panelId}`);
  if (panelEl) {
    panelEl.classList.add('active');
    panelEl.style.display = '';
  }
  
  updateHeaderTitles();
  if (activeTab === 'search') {
    renderSearchCatalog();
  } else if (activeTab === 'customers') {
    loadCustomers();
  } else if (activeTab === 'reports') {
    loadReports();
  } else if (activeTab === 'slots') {
    loadSlotPanel();
  } else if (activeTab === 'banners') {
    loadBanners();
    if (typeof loadAdminReels === 'function') loadAdminReels();
  } else if (activeTab === 'walogs') {
    loadWhatsAppLogs();
  } else if (activeTab === 'catalog') {
    if (typeof window.renderAdminCategoryChips === 'function') {
      window.renderAdminCategoryChips();
    }
  } else if (activeTab === 'wallets') {
    if (typeof window.loadAdminWallets === 'function') {
      window.loadAdminWallets();
    }
  }
}
window.switchAdminTab = switchAdminTab;

$$('.bottom-nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    switchAdminTab(btn.dataset.tab);
  });
});

function updateHeaderTitles() {
  const title = $('#tabTitle');
  const subtitle = $('#tabSubtitle');
  const kpis = $('#globalKpis');
  const smsPanel = $('#smsLogPanel');
  const courierStats = $('#courierDistributionArea');
  
  const isAltTab = ['catalog', 'search', 'returns', 'customers', 'reports', 'banners', 'walogs', 'slots', 'wallets'].includes(activeTab);
  const isAltStages = ['preparing', 'ready', 'completed', 'cancelled'].includes(activeTab);
  
  if (activeTab === 'walogs') {
    title.textContent = 'WhatsApp Notification Logs';
    subtitle.textContent = 'Live tracking history of automated order confirmations, invoices, and welcome messages.';
  }
  
  if (kpis) {
    kpis.style.display = (isAltTab || isAltStages) ? 'none' : 'grid';
  }
  if (smsPanel) {
    smsPanel.style.display = (isAltTab || isAltStages) ? 'none' : 'block';
  }
  if (courierStats) {
    courierStats.style.display = (isAltTab || isAltStages) ? 'none' : 'flex';
  }
  
  if (activeTab === 'unpaid') {
    title.textContent = 'Unpaid Orders';
    subtitle.textContent = 'View and confirm customer payments for unpaid order requests.';
  } else if (activeTab === 'paid') {
    title.textContent = 'Paid (Processing) Orders';
    subtitle.textContent = 'Start preparation or print invoices for paid customer orders.';
  } else if (activeTab === 'preparing') {
    title.textContent = 'Preparing Orders';
    subtitle.textContent = 'View orders currently being packaged and prepared.';
  } else if (activeTab === 'ready') {
    title.textContent = 'Ready to Dispatch';
    subtitle.textContent = 'Scan shipping barcodes or dispatch ready orders.';
  } else if (activeTab === 'shipped') {
    title.textContent = 'Shipped Orders';
    subtitle.textContent = 'Track shipped customer shipments and print invoices/receipts.';
  } else if (activeTab === 'completed') {
    title.textContent = 'Completed Orders';
    subtitle.textContent = 'View historical completed orders.';
  } else if (activeTab === 'cancelled') {
    title.textContent = 'Cancelled Orders';
    subtitle.textContent = 'View cancelled orders.';
  } else if (activeTab === 'search') {
    title.textContent = 'Search Product';
    subtitle.textContent = 'Look up any product by its SN code or name.';
  } else if (activeTab === 'catalog') {
    title.textContent = 'Add Products';
    subtitle.textContent = 'Upload product photos and build your VFS catalog using our smart layout wizard.';
  } else if (activeTab === 'returns') {
    title.textContent = 'Return Queries';
    subtitle.textContent = 'Verify unboxing videos and invoice screenshots to approve returns and credit points.';
  } else if (activeTab === 'customers') {
    title.textContent = 'Customer Database';
    subtitle.textContent = 'View all registered wholesale resellers, their purchase metrics, and loyalty tiers.';
  } else if (activeTab === 'reports') {
    title.textContent = 'Reports & Analytics';
    subtitle.textContent = 'View sales, month-over-month revenue, courier distribution, and product trends.';
  } else if (activeTab === 'slots') {
    title.textContent = '📹 8:30 PM Live Video Slot Management';
    subtitle.textContent = 'Toggle daily live session, set Google Meet URL, and dispatch WhatsApp join links.';
  } else if (activeTab === 'banners') {
    title.textContent = '🖼️ Hero Banners & Instagram Reels';
    subtitle.textContent = 'Upload or delete homepage hero slider banners and Instagram reels with instant live sync.';
  } else if (activeTab === 'wallets') {
    title.textContent = '👛 Customer Wallets & Store Credit Refunds';
    subtitle.textContent = 'View customer wallet balances, search by phone number, and credit store refunds.';
  }
}

// Attach instant search filter
$('#productSearchInput').addEventListener('input', () => {
  renderSearchCatalog();
});

// Attach courier filter change
const courierFilterSelect = $('#courierFilterSelect');
if (courierFilterSelect) {
  courierFilterSelect.addEventListener('change', () => {
    loadDashboard();
  });
}

// ── Load / Render Orders Data ──
async function loadDashboard() {
  const rawOrders = await window.VFS_DB.getOrders();
  
  // Guarantee single unique entry per order in dashboard
  const ordersMap = new Map();
  rawOrders.forEach(order => {
    const cid = String(order.id || '').replace('#', '').trim().toUpperCase();
    if (cid && !ordersMap.has(cid)) {
      ordersMap.set(cid, order);
    }
  });
  const ordersList = Array.from(ordersMap.values());
  
  // Normalize and backport legacy order statuses
  ordersList.forEach(order => {
    if (!order.status) {
      order.status = order.trackingId ? 'dispatched' : 'unpaid';
    } else if (order.status === 'paid' && order.trackingId) {
      order.status = 'dispatched';
    }
  });

  // Calculate Courier distribution (on all orders)
  let countDTDC = 0;
  let countST = 0;
  let countFedEx = 0;
  let countOthers = 0;

  ordersList.forEach(order => {
    const c = (order.carrier || '').trim().toLowerCase();
    if (c === 'dtdc') countDTDC++;
    else if (c === 'st courier') countST++;
    else if (c === 'fedex') countFedEx++;
    else countOthers++;
  });

  const statDTDC = $('#statDTDC');
  const statST = $('#statST');
  const statFedEx = $('#statFedEx');
  const statOthers = $('#statOthers');
  if (statDTDC) statDTDC.textContent = countDTDC;
  if (statST) statST.textContent = countST;
  if (statFedEx) statFedEx.textContent = countFedEx;
  if (statOthers) statOthers.textContent = countOthers;

  // Filter based on selected Courier Filter
  const selectedFilter = ($('#courierFilterSelect')?.value || 'all');
  let filteredOrders = ordersList;
  if (selectedFilter !== 'all') {
    filteredOrders = ordersList.filter(order => {
      const c = (order.carrier || '').trim().toLowerCase();
      if (selectedFilter === 'DTDC') return c === 'dtdc';
      if (selectedFilter === 'ST Courier') return c === 'st courier';
      if (selectedFilter === 'FedEx') return c === 'fedex';
      if (selectedFilter === 'others') {
        return c !== 'dtdc' && c !== 'st courier' && c !== 'fedex';
      }
      return true;
    });
  }

  // Calculate KPIs
  let totalSales = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let shippedCount = 0;
  let preparingCount = 0;
  let readyCount = 0;
  let completedCount = 0;
  let cancelledCount = 0;
  
  const unpaidContainer = $('#listUnpaid');
  const paidContainer = $('#listPaid');
  const shippedContainer = $('#listShipped');
  const preparingContainer = $('#listPreparing');
  const readyContainer = $('#listReady');
  const completedContainer = $('#listCompleted');
  const cancelledContainer = $('#listCancelled');
  
  if (unpaidContainer) unpaidContainer.innerHTML = '';
  if (paidContainer) paidContainer.innerHTML = '';
  if (shippedContainer) shippedContainer.innerHTML = '';
  if (preparingContainer) preparingContainer.innerHTML = '';
  if (readyContainer) readyContainer.innerHTML = '';
  if (completedContainer) completedContainer.innerHTML = '';
  if (cancelledContainer) cancelledContainer.innerHTML = '';
  
  filteredOrders.forEach(order => {
    const rawStatus = (order.status || '').trim().toLowerCase();
    const status = rawStatus || 'paid';

    if (status === 'unpaid') {
      unpaidCount++;
      if (unpaidContainer) renderOrderCard(order, unpaidContainer);
    } else if (status === 'paid' || status === 'confirmed' || status === 'processing') {
      totalSales += (order.total || 0) + (order.advanceAdjusted || 0);
      paidCount++;
      if (paidContainer) renderOrderCard(order, paidContainer);
    } else if (status === 'preparing') {
      totalSales += (order.total || 0) + (order.advanceAdjusted || 0);
      preparingCount++;
      if (preparingContainer) renderOrderCard(order, preparingContainer);
    } else if (status === 'ready') {
      totalSales += (order.total || 0) + (order.advanceAdjusted || 0);
      readyCount++;
      if (readyContainer) renderOrderCard(order, readyContainer);
    } else if (status === 'dispatched' || status === 'shipped') {
      totalSales += (order.total || 0) + (order.advanceAdjusted || 0);
      shippedCount++;
      if (shippedContainer) renderOrderCard(order, shippedContainer);
    } else if (status === 'completed' || status === 'delivered' || status === 'satisfied') {
      totalSales += (order.total || 0) + (order.advanceAdjusted || 0);
      completedCount++;
      if (completedContainer) renderOrderCard(order, completedContainer);
    } else if (status === 'cancelled') {
      cancelledCount++;
      if (cancelledContainer) renderOrderCard(order, cancelledContainer);
    } else if (status === 'returned') {
      if (shippedContainer) renderOrderCard(order, shippedContainer);
    }
  });
  
  if ($('#kpiSales')) $('#kpiSales').textContent = fmt(totalSales);
  if ($('#kpiPaid')) $('#kpiPaid').textContent = paidCount + shippedCount + preparingCount + readyCount + completedCount;
  if ($('#kpiUnpaid')) $('#kpiUnpaid').textContent = unpaidCount;
  
  if ($('#countUnpaid')) $('#countUnpaid').textContent = unpaidCount;
  if ($('#countPaid')) $('#countPaid').textContent = paidCount;
  if ($('#countShipped')) $('#countShipped').textContent = shippedCount;
  if ($('#countPreparing')) $('#countPreparing').textContent = preparingCount;
  if ($('#countReady')) $('#countReady').textContent = readyCount;
  if ($('#countCompleted')) $('#countCompleted').textContent = completedCount;
  if ($('#countCancelled')) $('#countCancelled').textContent = cancelledCount;
  
  const empty = (el, msg) => { if (el && el.innerHTML.trim() === '') el.innerHTML = `<div style="text-align:center;color:var(--color-muted);padding:40px 10px;font-size:1.3rem;">${msg}</div>`; };
  empty(unpaidContainer, 'No pending unpaid orders');
  empty(paidContainer, 'No paid orders processing');
  empty(shippedContainer, 'No shipped orders');
  empty(preparingContainer, 'No orders being prepared');
  empty(readyContainer, 'No orders ready to dispatch');
  empty(completedContainer, 'No completed orders');
  empty(cancelledContainer, 'No cancelled orders');
  
  loadReturnQueries();
  // Reviews section removed
}

function renderOrderCard(order, container) {
  const itemsText = order.items.map(item => {
    const snCode = item.sku || item.id ? `<span class="item-sku">${item.sku || ('SN-' + String(item.id).padStart(4,'0'))}</span>` : '';
    return `
    <div class="card-item-row">
      <span>${item.name} ${snCode} <span class="card-item-qty">x${item.qty}</span></span>
      <span>${fmt(item.price * item.qty)}</span>
    </div>
  `;
  }).join('');

  const card = document.createElement('div');
  card.className = 'order-card';
  card.innerHTML = `
    <div class="card-top">
      <span class="order-id">${escapeHtml(order.id)}</span>
      <span class="order-date">${escapeHtml(order.date)}</span>
    </div>
    <div class="card-customer">
      <span class="cust-name">${escapeHtml(order.name)}</span>
      <span class="cust-details">📞 ${escapeHtml(order.phone)}</span>
      <span class="cust-details">📍 ${escapeHtml(order.address)}, ${escapeHtml(order.city)} - ${escapeHtml(order.pincode)}</span>
    </div>
    <span class="card-carrier-badge">Carrier: ${escapeHtml(order.carrier)}</span>
    ${order.status === 'unpaid' ? `
      <div class="card-actions">
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')" style="grid-column: 1 / 2">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085; grid-column: 2 / 3;">Photo Slip</button>
        <button class="btn-card-danger" onclick="cancelOrder('${order.id}')" style="grid-column: 1 / -1">Cancel Order</button>
      </div>
    ` : order.status === 'paid' ? `
      <div class="card-actions">
        <button class="btn-card-primary" onclick="advanceOrderStage('${order.id}','preparing')" style="background:#e67e22;border-color:#e67e22;">Start Preparing</button>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
        <button class="btn-card-whatsapp" onclick="shareOnWhatsApp('${order.id}')" style="grid-column: 1 / -1">
          <svg viewBox="0 0 24 24" fill="currentColor" style="width:15px;height:15px;"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L0 24l6.335-1.662c1.746.953 3.71 1.458 5.704 1.46h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
          Send Receipt
        </button>
        <button class="btn-card-danger" onclick="cancelOrder('${order.id}')">Cancel Order</button>
      </div>
    ` : order.status === 'preparing' ? `
      <div class="card-actions">
        <button class="btn-card-primary" onclick="advanceOrderStage('${order.id}','ready')" style="background:#8e44ad;border-color:#8e44ad;">Mark Ready to Dispatch</button>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
      </div>
    ` : order.status === 'ready' ? `
      <div class="card-actions">
        <button class="btn-card-primary" onclick="openScanner('${order.id}')">Scan Barcode & Dispatch</button>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
      </div>
    ` : order.status === 'dispatched' ? `
      <div class="card-actions">
        <div class="card-tracking-assigned" style="grid-column: 1 / -1; margin-bottom: 6px;">
          <strong>Shipped via ${escapeHtml(order.carrier)}</strong><br>
          Tracking ID: <code>${escapeHtml(order.trackingId)}</code>
        </div>
        <button class="btn-card-primary" onclick="markOrderDelivered('${order.id}')" style="background:#27ae60; border-color:#27ae60;">Mark Delivered</button>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
        <button class="btn-card-whatsapp" onclick="shareOnWhatsApp('${order.id}')" style="grid-column: 1 / -1">
          <svg viewBox="0 0 24 24" fill="currentColor" style="width:15px;height:15px;"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L0 24l6.335-1.662c1.746.953 3.71 1.458 5.704 1.46h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
          Send WhatsApp
        </button>
      </div>
    ` : order.status === 'delivered' ? `
      <div class="card-actions">
        <div class="card-tracking-assigned" style="grid-column: 1 / -1; margin-bottom: 6px; background:#e8f8f0; color:#27ae60; border-color:#27ae60; font-weight:700; text-align:center;">
          ✓ Delivered Successfully
        </div>
        <button class="btn-card-primary" onclick="advanceOrderStage('${order.id}','completed')" style="background:#1565c0;border-color:#1565c0;">Mark Completed</button>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
      </div>
    ` : order.status === 'completed' ? `
      <div class="card-actions">
        <div class="card-tracking-assigned" style="grid-column: 1 / -1; background:#e8f0ff; color:#1565c0; border-color:#1565c0; font-weight:700; text-align:center;">
          ✓ Order Completed
        </div>
        <button class="btn-card-secondary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
      </div>
    ` : order.status === 'cancelled' ? `
      <div class="card-actions">
        <div class="card-tracking-assigned" style="grid-column: 1 / -1; background:#fff0f0; color:#e74c3c; border-color:#e74c3c; font-weight:700; text-align:center;">
          ✗ Order Cancelled
        </div>
      </div>
    ` : `
      <div class="card-actions">
        <div class="card-tracking-assigned" style="grid-column: 1 / -1; margin-bottom: 6px; background:#e8f8f0; color:#27ae60; border-color:#27ae60; font-weight:700; text-align:center;">
          ✓ Delivered / Returned
        </div>
        <button class="btn-card-primary" onclick="printInvoice('${order.id}')">Print Invoice</button>
        <button class="btn-card-secondary" onclick="printPhotoSlip('${order.id}')" style="background:#e8f8f5; border-color:#a3e4d7; color:#16a085;">Photo Slip</button>
      </div>
    `}
  `;
  container.appendChild(card);
}


// ── Modern Luxury GST Tax Invoice Printing & PDF Generation ──
// ── Dead shadowed printInvoice removed (uses hardened definition below) ──

window.downloadInvoicePDF = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId) || { id: orderId, name: 'Valued Customer', items: [], total: 0 };
  
  adminToast("Generating luxury tax invoice... 📄");

  const items = Array.isArray(order.items) && order.items.length ? order.items : [{ name: 'Imitation Jewellery Items', qty: 1, price: Number(order.total || 0), id: 1 }];

  const subtotal = order.subtotal || items.reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
  const shipping = (order.shipping !== undefined && order.shipping !== null && order.shipping !== '') ? Number(order.shipping) : 90;
  const gstAmt = order.gstAmount || Math.round(subtotal * 3 / 103);
  const cgst = Math.round(gstAmt / 2);
  const sgst = gstAmt - cgst;
  const advanceAmt = order.advanceAdjusted || order.advanceDeducted || 0;
  const couponAmt = order.couponDiscount || 0;
  const walletAmt = order.walletDiscount || 0;
  const total = (order.total !== undefined && order.total !== null && order.total !== '') ? Number(order.total) : Math.max(0, subtotal + shipping - couponAmt - advanceAmt - walletAmt);

  const tableRows = items.map((item, idx) => `
    <tr style="border-bottom: 1px solid #eeeeee;">
      <td style="padding: 10px; font-size: 10pt; color: #121212;">${idx + 1}</td>
      <td style="padding: 10px; font-size: 10pt; color: #121212;">
        <strong>${escapeHtml(item.name)}</strong><br>
        <span style="font-size:8.5pt; color:#666666;">SKU: ZU1-${item.id || idx + 1} | HSN: 7117 (Imitation Jewellery)</span>
      </td>
      <td style="padding: 10px; font-size: 10pt; color: #121212;">${fmt(item.price)}</td>
      <td style="padding: 10px; font-size: 10pt; color: #121212;">${item.qty}</td>
      <td style="padding: 10px; font-size: 10pt; text-align: right; color: #121212; font-weight: 700;">${fmt(item.price * item.qty)}</td>
    </tr>
  `).join('');

  let totalsHtml = `
    <tr>
      <td style="padding: 4px 0; color: #333333;">Subtotal:</td>
      <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #121212;">${fmt(subtotal)}</td>
    </tr>
    <tr>
      <td style="padding: 4px 0; color: #333333;">Shipping Fee:</td>
      <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #121212;">${fmt(shipping)}</td>
    </tr>
    <tr>
      <td style="padding: 4px 0; color: #555555;">GST 3% (Inclusive):</td>
      <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #121212;">${fmt(gstAmt)} <span style="font-size: 8pt; color: #888; font-weight: normal;">(Included)</span></td>
    </tr>
    <tr>
      <td colspan="2" style="padding: 0 0 4px 0; font-size: 8pt; color: #777; text-align: right;">
        (CGST 1.5%: ${fmt(cgst)} | SGST 1.5%: ${fmt(sgst)} — Inclusive in Item Price)
      </td>
    </tr>
  `;

  if (couponAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: #27ae60;">Coupon Discount (${escapeHtml(order.couponCode || '')}):</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #27ae60;">-${fmt(couponAmt)}</td>
      </tr>
    `;
  }
  if (advanceAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: #27ae60;">Advance Paid Adjusted:</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #27ae60;">-${fmt(advanceAmt)}</td>
      </tr>
    `;
  }
  if (walletAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: #27ae60;">Store Wallet Discount:</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #27ae60;">-${fmt(walletAmt)}</td>
      </tr>
    `;
  }
  totalsHtml += `
    <tr style="font-size: 11.5pt; font-weight: 900; border-top: 2px solid #D4AF37; color: #121212;">
      <td style="padding: 10px 0 0 0; color: #121212;">Grand Total:</td>
      <td style="text-align: right; padding: 10px 0 0 0; color: #D4AF37; font-size: 13pt;">${fmt(total)}</td>
    </tr>
  `;

  const printHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>VFS Jewels Invoice ${escapeHtml(order.id)}</title>
      <style>
        body { font-family: 'Helvetica Neue', Arial, sans-serif; color: #121212; background: #fff; margin: 0; padding: 20px; }
        .invoice-box { max-width: 800px; margin: auto; border: 1px solid #D4AF37; padding: 30px; border-radius: 8px; box-shadow: 0 4px 20px rgba(0,0,0,0.05); }
        .top-banner { background: #D4AF37; height: 6px; margin: -30px -30px 20px -30px; border-radius: 8px 8px 0 0; }
        .header-row { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #D4AF37; padding-bottom: 16px; margin-bottom: 24px; }
        .brand-logo { font-size: 26px; font-weight: 900; letter-spacing: 2px; color: #121212; margin: 0; }
        .brand-logo span { color: #D4AF37; }
        .invoice-title-badge { background: #fdfbf7; border: 1px solid #D4AF37; padding: 8px 16px; border-radius: 4px; text-align: right; }
        .invoice-title-badge h2 { margin: 0; font-size: 16px; color: #D4AF37; text-transform: uppercase; }
        .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 30px; margin-bottom: 30px; font-size: 9.5pt; line-height: 1.6; }
        .gstin-tag { font-weight: 800; color: #D4AF37; font-size: 10pt; margin-top: 4px; display: inline-block; }
        table.items-table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
        table.items-table th { background: #fdfbf7; border-top: 1px solid #D4AF37; border-bottom: 1px solid #D4AF37; padding: 10px; font-size: 9pt; text-transform: uppercase; text-align: left; }
        .footer-note { font-size: 8pt; color: #666; margin-top: 30px; border-top: 1px solid #eee; padding-top: 12px; text-align: center; }
        @media print {
          body { padding: 0; }
          .invoice-box { border: none; box-shadow: none; padding: 0; }
        }
      </style>
    </head>
    <body>
      <div class="invoice-box">
        <div class="top-banner"></div>
        <div class="header-row">
          <div>
            <h1 class="brand-logo">VFS JEWELS<span>.</span></h1>
            <p style="margin: 4px 0 0 0; font-size: 9pt; color: #666;">Handcrafted Premium Anti-Tarnish Imitation Jewellery</p>
          </div>
          <div class="invoice-title-badge">
            <h2>INVOICE</h2>
            <div style="font-size: 9pt; margin-top: 4px;">
              <strong>Invoice ID:</strong> INV-${escapeHtml(String(order.id || '').replace('#', ''))}<br>
              <strong>Order ID:</strong> ${escapeHtml(order.id)}<br>
              <strong>Date:</strong> ${escapeHtml(order.date || new Date().toLocaleDateString('en-IN'))}<br>
              <strong>Payment:</strong> <span style="color:#27ae60;">${escapeHtml(order.paymentMethod || 'Online Paid')}</span>
            </div>
          </div>
        </div>

        <div class="grid-2">
          <div>
            <strong style="text-transform: uppercase; color: #555; font-size: 8.5pt;">SOLD BY (SUPPLIER):</strong><br>
            <strong style="font-size: 11pt; color: #121212;">VFS Jewels Main Store</strong><br>
            42, 2nd Floor, Natwar Kurpa Complex,<br>
            Narayana Mudali Street, Sowcarpet, George Town,<br>
            Chennai, Tamil Nadu - 600001<br>
            Email: accounts@vfsjewels.store | Web: vfsjewels.store<br>
            <span class="gstin-tag">GSTIN: 33AAFVC8491A1ZX</span>
          </div>
          <div>
            <strong style="text-transform: uppercase; color: #555; font-size: 8.5pt;">SHIP TO (CUSTOMER):</strong><br>
            <strong style="font-size: 11pt; color: #121212;">${escapeHtml(order.name)}</strong><br>
            Address: ${escapeHtml(order.address)}<br>
            City: ${escapeHtml(order.city)} - ${escapeHtml(order.pincode)}<br>
            Phone: +91 ${escapeHtml(order.phone)}<br>
            Carrier: <strong>${escapeHtml(order.carrier || 'DTDC')}</strong>
          </div>
        </div>

        <table class="items-table">
          <thead>
            <tr>
              <th style="width: 8%;">S.No</th>
              <th>Description of Goods &amp; SKU</th>
              <th style="width: 15%;">Rate</th>
              <th style="width: 10%;">Qty</th>
              <th style="width: 18%; text-align: right;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows}
          </tbody>
        </table>

        <div style="display: flex; justify-content: flex-end; margin-bottom: 20px;">
          <table style="width: 300px; font-size: 9.5pt; line-height: 1.6; border-collapse: collapse;">
            ${totalsHtml}
          </table>
        </div>

        <div class="footer-note">
          <p style="margin:2px 0;">• Official Store GSTIN: <strong>33AAFVC8491A1ZX</strong> | HSN Code: 7117 (Imitation Jewellery)</p>
          <p style="margin:2px 0;">• This is a computer-generated invoice and requires no physical signature.</p>
          <p style="margin:6px 0 0 0; color:#D4AF37; font-weight:800; font-size:10pt;">Thank you for shopping with VFS Jewels Sowcarpet! 🌸</p>
        </div>
      </div>

      <script>
        window.onload = function() {
          window.print();
        };
      </script>
    </body>
    </html>
  `;

  const printWin = window.open('', '_blank', 'width=850,height=900');
  if (printWin) {
    printWin.document.write(printHtml);
    printWin.document.close();
  } else {
    alert("Please allow popups to print invoice!");
  }
};

// ── WhatsApp Receipt Share Action ──
window.shareOnWhatsApp = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (!order) return;

  // Auto-download the PDF Invoice (convenience action, don't let failures block WhatsApp redirect)
  try {
    await downloadInvoicePDF(orderId);
  } catch (pdfErr) {
    console.warn("Auto-invoice download failed:", pdfErr);
  }

  const itemsText = order.items.map(item => `- ${item.name} x${item.qty} (${fmt(item.price * item.qty)})`).join('\n');
  
  let msg = `Hello *${order.name}*,\n\n`;
  if (order.status === 'unpaid') {
    msg += `Thank you for choosing *VFS Jewels*! 💎🌸 I have attached your formal Invoice PDF below. Here is your order summary:\n\n`;
  } else if (order.trackingId) {
    msg += `Your order with *VFS Jewels* has been shipped! 🚀📦 I have attached your formal Invoice PDF below. Here is your receipt details:\n\n`;
  } else {
    msg += `Thank you for your payment! Your order with *VFS Jewels* is being processed. 💳✨ I have attached your formal Invoice PDF below. Here is your receipt details:\n\n`;
  }
  
  msg += `*Order ID:* ${order.id}\n`;
  msg += `*Date:* ${order.date}\n\n`;
  msg += `*Items:*\n${itemsText}\n\n`;
  msg += `*Subtotal:* ${fmt(order.subtotal)}\n`;
  msg += `*Shipping Fee:* ${fmt(order.shipping)}\n`;
  msg += `*Grand Total:* ${fmt(order.total)}\n\n`;
  
  if (order.status === 'unpaid') {
    msg += `*Payment Status:* Pending Payment\n\n`;
    msg += `Please complete your payment to confirm your order.`;
  } else if (order.trackingId) {
    msg += `*Shipping Partner:* ${order.carrier}\n`;
    msg += `*Tracking ID:* ${order.trackingId}\n\n`;
    msg += `Track your order timeline directly on our store or at: https://www.google.com/search?q=${order.carrier}+tracking+${order.trackingId}`;
  } else {
    msg += `*Payment Status:* Paid & Confirmed\n\n`;
    msg += `We will notify you with the tracking details as soon as your package is dispatched!`;
  }
  
  msg += `\n\nThank you for shopping with VFS Jewels Sowcarpet!`;
  
  openWhatsAppChat(order.phone, msg);
};

// ── Mark Paid Action ──
window.markOrderPaid = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (order) {
    await window.VFS_DB.updateOrder(orderId, { status: 'paid' });
    adminToast(`Payment confirmed for Order ${orderId} 💳`);
    
    // Log Simulated SMS
    const smsMsg = `VFS Jewels: Payment confirmed for Order ${order.id}. Your invoice is ready! Track at https://www.vfsjewels.store/`;
    logSimulatedSMS(order.phone, smsMsg);
    
    await loadDashboard();
  }
};

// ── Delete/Cancel Order Action ──
window.deleteOrder = async function(orderId) {
  if (!confirm(`Are you sure you want to delete order ${orderId}?`)) return;
  const cleanId = String(orderId).replace('#', '').trim();
  const hashId = '#' + cleanId;
  
  if (window.VFS_CLOUD_ACTIVE) {
    try {
      await Promise.all([
        window.db.collection('orders').doc(cleanId).delete().catch(() => {}),
        window.db.collection('orders').doc(hashId).delete().catch(() => {})
      ]);
    } catch(e) {
      console.error(e);
    }
  } else {
    const stored = localStorage.getItem('vfs_orders');
    if (stored) {
      const list = JSON.parse(stored).filter(o => String(o.id).replace('#', '').trim().toUpperCase() !== cleanId.toUpperCase());
      localStorage.setItem('vfs_orders', JSON.stringify(list));
    }
  }
  adminToast(`Order ${orderId} has been deleted`, 'error');
  await loadDashboard();
};

// ── Barcode Synthesizer beep Sound ──
function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1400, ctx.currentTime); // high pitch beep
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch (e) {
    console.warn("Audio Context blocked or unsupported:", e);
  }
}

// ── Webcam Barcode Scanner Logic ──
let codeReader = null;

window.openScanner = async function(orderId) {
  activeScanOrderId = orderId;
  let hasScanned = false; // guard: only process the first successful scan
  const modal = $('#scannerModal');
  modal.classList.add('active');
  
  // Set empty tracking value and dynamic placeholder
  const carrier = await getOrderCarrier(orderId);
  const prefix = carrier === 'BlueDart' ? 'BD-' : (carrier === 'Delhivery' ? 'DL-' : 'DT-');
  const dummyCode = prefix + Math.floor(1000000 + Math.random() * 9000000) + '-IN';
  $('#manualTrackingId').value = '';
  $('#manualTrackingId').placeholder = `e.g. ${dummyCode}`;
  
  // Focus the manual input field
  setTimeout(() => {
    $('#manualTrackingId').focus();
  }, 100);
  
  const video = $('#scannerVideo');
  
  // Request user camera stream with preferred rear-facing mode
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    .then(stream => {
      video.srcObject = stream;
      $('#simScannerOverlay').style.display = 'flex';
      
      if (typeof ZXing !== 'undefined') {
        if (!codeReader) {
          codeReader = new ZXing.BrowserMultiFormatReader();
        }
        
        // Decode directly from camera media stream
        codeReader.decodeFromStream(stream, video, (result, err) => {
          // Guard: ignore all callbacks after the first successful scan
          if (hasScanned) return;
          
          if (result) {
            hasScanned = true; // lock out further callbacks immediately
            const scannedCode = result.text;
            playBeep();
            assignTrackingId(activeScanOrderId, scannedCode);
            closeScannerModal();
            adminToast(`Barcode Scanned! Tracking ID: ${scannedCode}`);
            
            setTimeout(() => {
              printInvoice(activeScanOrderId);
            }, 800);
          }
          
          if (err && !(err instanceof ZXing.NotFoundException)) {
            console.warn("ZXing scanner decode error:", err);
          }
        })
        .then(controls => {
          scannerStream = controls;
          $('#simScannerOverlay span').textContent = 'Camera active. Point at barcode to scan...';
        })
        .catch(decodeErr => {
          console.warn("ZXing decodeFromStream initialization failed:", decodeErr);
          scannerStream = stream;
          $('#simScannerOverlay span').textContent = 'Camera active. Real-time decoding unavailable.';
        });
      } else {
        scannerStream = stream;
        $('#simScannerOverlay span').textContent = 'Camera active. Real-time decoding unavailable.';
      }
    })
    .catch(err => {
      console.warn("Webcam access failed, using manual fallback:", err);
      scannerStream = null;
      video.srcObject = null;
      $('#simScannerOverlay').style.display = 'none';
      adminToast('Camera feed unavailable. Manual entry enabled.', 'error');
    });
};

async function getOrderCarrier(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  return order ? order.carrier : 'Standard';
}

async function assignTrackingId(orderId, trackingId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (order) {
    await window.VFS_DB.updateOrder(orderId, { trackingId: trackingId, status: 'dispatched' });
    
    // Log Simulated SMS
    const smsMsg = `VFS Jewels: Order ${order.id} shipped via ${order.carrier}. Tracking ID: ${order.trackingId}. Track at https://www.vfsjewels.store/`;
    logSimulatedSMS(order.phone, smsMsg);
    
    // Send automated simulated notification to Customer WhatsApp
    sendSimulatedWhatsAppNotification(order, trackingId);
    
    await loadDashboard();
  }
}

function sendSimulatedWhatsAppNotification(order, trackingId) {
  const waMsg = `Hello ${order.name},\n\nGood news! Your VFS Jewellery Order *${order.id}* has been shipped via *${order.carrier}*.\n\n*Tracking ID:* ${trackingId}\n\nTrack your shipment live on our website or at: https://www.google.com/search?q=${order.carrier}+tracking+${trackingId}\n\nThank you for shopping with VFS Jewels! 💎🌸`;
  console.log(`[Simulated Notification Sent to ${order.phone}]:\n`, waMsg);
}

function closeScannerModal() {
  const modal = $('#scannerModal');
  modal.classList.remove('active');
  
  if (scannerStream) {
    if (typeof scannerStream.stop === 'function') {
      scannerStream.stop();
    } else if (typeof scannerStream.getTracks === 'function') {
      scannerStream.getTracks().forEach(track => track.stop());
    }
    scannerStream = null;
  }
  $('#scannerVideo').srcObject = null;
  activeScanOrderId = null;
}

$('#closeScanner').addEventListener('click', closeScannerModal);
$('#scannerModal').addEventListener('click', (e) => {
  if (e.target === $('#scannerModal')) closeScannerModal();
});

// Manual entry submission inside scanner modal
$('#btnManualSubmit').addEventListener('click', () => {
  const val = $('#manualTrackingId').value.trim();
  if (!val) {
    adminToast('Please enter a tracking ID', 'error');
    return;
  }
  
  assignTrackingId(activeScanOrderId, val);
  closeScannerModal();
  adminToast(`Tracking ID manually assigned: ${val}`);
  
  setTimeout(() => {
    printInvoice(activeScanOrderId);
  }, 800);
});

// Trigger Assign Tracking ID on Enter keypress inside manual input field
$('#manualTrackingId').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#btnManualSubmit').click();
  }
});

// On-demand simulation for barcode scanning
$('#btnSimulateScan').addEventListener('click', async () => {
  const carrier = await getOrderCarrier(activeScanOrderId);
  const prefix = carrier === 'BlueDart' ? 'BD-' : (carrier === 'Delhivery' ? 'DL-' : 'DT-');
  const dummyCode = prefix + Math.floor(1000000 + Math.random() * 9000000) + '-IN';
  
  playBeep();
  assignTrackingId(activeScanOrderId, dummyCode);
  closeScannerModal();
  adminToast(`Barcode Scanned Successfully! Tracking ID: ${dummyCode}`);
  
  setTimeout(() => {
    printInvoice(activeScanOrderId);
  }, 800);
});

// ── Print Invoice Bill Builder ──
window.printInvoice = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (!order) return;
  
  const tableRows = order.items.map((item, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td><strong>${escapeHtml(item.name)}</strong><br><span style="font-size:8pt;color:#666">Imitation Fashion Jewellery</span></td>
      <td>${fmt(item.price)}</td>
      <td>${escapeHtml(item.qty)}</td>
      <td class="text-right">${fmt(item.price * item.qty)}</td>
    </tr>
  `).join('');
  
  const printContainer = $('#invoicePrintContainer');
  printContainer.innerHTML = `
    <div class="invoice-box">
      <div class="invoice-header">
        <div>
          <div class="invoice-logo">VFS<span>.</span></div>
          <p style="font-size:9pt;color:#666;margin-top:4px;">Handcrafted Premium Imitation Jewellery</p>
        </div>
        <div class="invoice-meta">
          <h2 style="color:#D4AF37;text-transform:uppercase;font-size:18px;margin-bottom:6px;">Invoice</h2>
          <p><strong>Invoice ID:</strong> INV-${escapeHtml(String(order.id || '').replace('#', ''))}</p>
          <p><strong>Order ID:</strong> ${escapeHtml(order.id)}</p>
          <p><strong>Date:</strong> ${escapeHtml(order.date)}</p>
          <p><strong>Status:</strong> <span style="color:#27AE60;font-weight:700;text-transform:uppercase;">${escapeHtml(order.status)}</span></p>
        </div>
      </div>
      
      <div class="invoice-addresses">
        <div>
          <h4>Sold By:</h4>
          <strong>VFS Jewels Main Store</strong><br>
          42, 2nd Floor, Natwar Kurpa Complex,<br>
          Narayana Mudali Street, Sowcarpet, George Town,<br>
          Chennai, Tamil Nadu - 600001<br>
          Email: accounts@vfsjewels.store | GSTIN: 33AAFVC8491A1ZX
        </div>
        <div>
          <h4>Ship To:</h4>
          <strong>${escapeHtml(order.name)}</strong><br>
          Address: ${escapeHtml(order.address)}<br>
          City: ${escapeHtml(order.city)} - ${escapeHtml(order.pincode)}<br>
          Phone: +91 ${escapeHtml(order.phone)}
        </div>
      </div>
      
      <table class="invoice-table">
        <thead>
          <tr>
            <th style="width:8%">S.No</th>
            <th>Description of Goods</th>
            <th style="width:15%">Rate</th>
            <th style="width:10%">Qty</th>
            <th style="width:18%" class="text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
      </table>
      
      <div class="invoice-summary">
        <table class="summary-table">
          <tr>
            <td>Subtotal:</td>
            <td>${fmt(order.subtotal)}</td>
          </tr>
          <tr>
            <td>Shipping Fee:</td>
            <td>${fmt(order.shipping)}</td>
          </tr>
          <tr>
            <td>GST 3% (Inclusive):</td>
            <td>${fmt(order.gstAmount || Math.round((order.subtotal || 0) * 0.03))} (Included)</td>
          </tr>
          ${order.couponDiscount ? `
            <tr style="color: green;">
              <td>Coupon Discount (${order.couponCode || ''}):</td>
              <td>-${fmt(order.couponDiscount)}</td>
            </tr>
          ` : ''}
          ${(order.advanceAdjusted || order.advanceDeducted) ? `
            <tr style="color: green;">
              <td>Advance Adjusted:</td>
              <td>-${fmt(order.advanceAdjusted || order.advanceDeducted)}</td>
            </tr>
          ` : ''}
          ${order.walletDiscount ? `
            <tr style="color: green;">
              <td>Wallet Points Adjusted:</td>
              <td>-${fmt(order.walletDiscount)}</td>
            </tr>
          ` : ''}
          <tr class="grand-total">
            <td>Grand Total:</td>
            <td>${fmt(order.total)}</td>
          </tr>
        </table>
      </div>
      
      ${order.trackingId ? `
        <div class="invoice-barcode">
          <p style="font-size:8pt;color:#666;margin-bottom:6px;">Shipping Partner: <strong>${order.carrier}</strong></p>
          <!-- Barcode simulation -->
          <div class="invoice-barcode-img">
            ${Array.from({length: 34}).map(() => {
              const width = [1, 2, 3][Math.floor(Math.random() * 3)];
              const space = [1, 2][Math.floor(Math.random() * 2)];
              return `<div style="width:${width}px;margin-right:${space}px;height:100%"></div>`;
            }).join('')}
          </div>
          <div style="font-family:monospace;font-size:9pt;letter-spacing:5px;margin-top:6px;">${order.trackingId}</div>
        </div>
      ` : ''}
      
      <div class="invoice-footer">
        <p>This is a computer-generated invoice. No signature required.</p>
        <p style="margin-top:6px;font-weight:700;">Thank you for your business! VFS Jewellery Sowcarpet</p>
      </div>
    </div>
  `;
  
  // Call printing menu
  window.print();
};

// ── Helper: Mobile Slip Preview Modal ──
function openSlipPreviewModal(imgUrl, orderId, itemNum) {
  let modal = document.getElementById('slipPreviewModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'slipPreviewModal';
    modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.88);z-index:10000;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;backdrop-filter:blur(10px);';
    document.body.appendChild(modal);
  }
  modal.innerHTML = `
    <div style="background:#1b1b1e; border:1px solid #2a2a2e; border-radius:14px; max-width:95vw; max-height:92vh; display:flex; flex-direction:column; padding:16px; text-align:center; box-shadow:0 10px 30px rgba(0,0,0,0.5);">
      <h3 style="color:#D4AF37; font-size:1.6rem; margin-bottom:4px; font-weight:700;">Dispatch Slip ${orderId}</h3>
      <p style="color:#8e8e93; font-size:1.15rem; margin-bottom:12px;">Tap & Hold image to Save / Share on phone</p>
      <div style="overflow-y:auto; max-height:65vh; margin-bottom:14px; border-radius:8px; background:#fff; padding:6px;">
        <img src="${imgUrl}" style="width:100%; max-width:500px; display:block; margin:0 auto; border-radius:6px;" alt="Dispatch Slip">
      </div>
      <div style="display:flex; gap:10px; justify-content:center;">
        <a href="${imgUrl}" download="VFS_Slip_${orderId}_Item${itemNum}.jpg" target="_blank" style="background:#27ae60; color:#fff; padding:10px 22px; border-radius:8px; font-weight:700; text-decoration:none; font-size:1.3rem;">Save Image</a>
        <button onclick="document.getElementById('slipPreviewModal').style.display='none'" style="background:#3a3a3c; color:#fff; border:none; padding:10px 22px; border-radius:8px; font-weight:700; font-size:1.3rem; cursor:pointer;">Close</button>
      </div>
    </div>
  `;
  modal.style.display = 'flex';
}

// ── Pure HTML5 2D Canvas Photo Slip Generator (100% Mobile Compatible) ──
async function generatePhotoSlipCanvas(order, item) {
  const canvas = document.createElement('canvas');
  canvas.width = 750;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');

  // Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Top Accent Bar (Gold)
  ctx.fillStyle = '#D4AF37';
  ctx.fillRect(0, 0, canvas.width, 12);

  // Header Title: VFS. Dispatch Slip
  ctx.fillStyle = '#000000';
  ctx.font = '900 28px "Lato", sans-serif';
  ctx.fillText('VFS', 40, 60);

  ctx.fillStyle = '#D4AF37';
  ctx.fillText('.', 102, 60);

  ctx.fillStyle = '#000000';
  ctx.font = '700 22px "Lato", sans-serif';
  ctx.fillText('Dispatch Slip', 118, 60);

  ctx.fillStyle = '#666666';
  ctx.font = '400 12px "Lato", sans-serif';
  ctx.fillText('Handcrafted Premium Imitation Jewellery • vfsjewels.store', 40, 80);

  // Header Right: Order Info
  ctx.textAlign = 'right';
  ctx.fillStyle = '#000000';
  ctx.font = '700 14px "Lato", sans-serif';
  ctx.fillText(`Order ID: ${order.id}`, 710, 52);
  ctx.font = '400 13px "Lato", sans-serif';
  ctx.fillText(`Customer: ${order.name || 'Customer'}`, 710, 72);
  ctx.textAlign = 'left';

  // Divider Line
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(40, 100);
  ctx.lineTo(710, 100);
  ctx.stroke();

  // Load Product Image
  let imgSrc = (item.img || '').replace(/\/upload\/[^/]+\//, '/upload/');
  if (imgSrc) {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
        img.src = imgSrc;
      });
      if (img.complete && img.naturalWidth > 0) {
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(40, 120, 670, 430);
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.strokeRect(40, 120, 670, 430);

        const maxW = 630;
        const maxH = 390;
        let scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        let w = img.naturalWidth * scale;
        let h = img.naturalHeight * scale;
        let x = 40 + (670 - w) / 2;
        let y = 120 + (430 - h) / 2;

        ctx.drawImage(img, x, y, w, h);
      }
    } catch(e) {}
  }

  // Product Details Box
  ctx.fillStyle = '#fdfefe';
  ctx.fillRect(40, 575, 670, 250);
  ctx.strokeStyle = '#ebf5fb';
  ctx.lineWidth = 1;
  ctx.strokeRect(40, 575, 670, 250);

  ctx.fillStyle = '#2980b9';
  ctx.fillRect(40, 575, 6, 250);

  ctx.fillStyle = '#1e293b';
  ctx.font = '700 22px "Lato", sans-serif';
  ctx.fillText((item.name || 'Jewellery Item').substring(0, 42), 65, 615);

  ctx.font = '400 15px "Lato", sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Product Code / SKU:', 65, 665);
  ctx.font = '700 16px monospace';
  ctx.fillStyle = '#0f172a';
  ctx.fillText(item.sku || 'N/A', 230, 665);

  ctx.font = '400 15px "Lato", sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Quantity Ordered:', 65, 715);
  ctx.font = '900 22px "Lato", sans-serif';
  ctx.fillStyle = '#e74c3c';
  ctx.fillText(`${item.qty || 1} pcs`, 230, 715);

  ctx.strokeStyle = '#d5dbdb';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(380, 595);
  ctx.lineTo(380, 805);
  ctx.stroke();

  ctx.font = '400 15px "Lato", sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Stock Before Purchase:', 405, 665);
  ctx.font = '700 18px "Lato", sans-serif';
  ctx.fillStyle = '#64748b';
  ctx.fillText(`${item.stockBefore !== undefined ? item.stockBefore : 'N/A'}`, 600, 665);

  ctx.font = '400 15px "Lato", sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Stock After Purchase:', 405, 715);
  ctx.font = '900 18px "Lato", sans-serif';
  ctx.fillStyle = '#27ae60';
  ctx.fillText(`${item.stockAfter !== undefined ? item.stockAfter : 'N/A'}`, 600, 715);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#95a5a6';
  ctx.font = '400 12px "Lato", sans-serif';
  ctx.fillText('Please cross-check stock count before packaging • Handcrafted in India • vfsjewels.store', 375, 875);

  return canvas.toDataURL('image/jpeg', 0.95);
}

// ── Print Photo Dispatch Slip Builder (100% Mobile & Desktop Compatible) ──
// ── Print Photo Dispatch Slip Builder (100% Mobile & Desktop Compatible) ──
window.printPhotoSlip = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (!order) return;

  adminToast("Generating Product Photo Slip PDF...");

  const items = order.items || [];
  const allProducts = window.VFS_PRODUCTS_CACHE || DEFAULT_PRODUCTS || [];

  const wrapper = document.createElement('div');
  wrapper.style.position = 'absolute';
  wrapper.style.top = '0';
  wrapper.style.left = '-9999px';
  wrapper.style.width = '750px';

  const tempDiv = document.createElement('div');
  tempDiv.style.width = '750px';
  tempDiv.style.background = '#ffffff';
  tempDiv.style.color = '#000000';
  tempDiv.style.padding = '24px';
  tempDiv.style.fontFamily = "'Lato', sans-serif";

  const productCardsHtml = items.map((item, idx) => {
    // Search catalog by ID, SKU, or Name to get exact unique product photo
    const catalogItem = allProducts.find(p => p.id === item.id || p.sku === item.sku || (p.name && item.name && p.name.toLowerCase() === item.name.toLowerCase()));
    
    let imgSrc = (catalogItem && (catalogItem.img || catalogItem.mainImg || (catalogItem.images && catalogItem.images[0]))) || item.img || item.image || '';
    
    // Assign guaranteed 100% unique photo asset if missing or generic
    if (!imgSrc || imgSrc.includes('hero_banner') || imgSrc.length < 5) {
      imgSrc = `../assets/p_photo_${(idx % 12) + 1}.png`;
    } else if (imgSrc.includes('cloudinary.com') && !imgSrc.includes('w_300')) {
      imgSrc = imgSrc.replace(/\/upload\/[^/]+\//, '/upload/f_auto,q_auto,w_300/');
    }

    return `
    <div style="border: 1px solid #cccccc; padding: 12px; background: #fafafa; border-radius: 4px; display: flex; flex-direction: column; align-items: center; text-align: left; box-sizing: border-box;">
      <div style="width: 160px; height: 160px; background: #ffffff; border: 1px solid #e2e8f0; display: flex; align-items: center; justify-content: center; margin-bottom: 10px; overflow: hidden; border-radius: 4px;">
        <img src="${imgSrc}" style="max-width: 100%; max-height: 100%; object-fit: contain;" crossorigin="anonymous">
      </div>
      <div style="width: 100%; font-size: 9.5pt; line-height: 1.6; color: #222222;">
        <div><strong>qty orderd :</strong> ${item.qty || 1}</div>
        <div><strong>price :</strong> ${fmt(item.price)}</div>
        <div><strong>product :</strong> ${escapeHtml(item.name || 'VFS Jewel Item')}</div>
        <div><strong>product code :</strong> ${escapeHtml(item.sku || item.id || `VFS-SKU-${idx+1}`)}</div>
      </div>
    </div>
    `;
  }).join('');

  tempDiv.innerHTML = `
    <div style="border: 1px solid #9ca3af; padding: 20px; background: #ffffff;">
      <h2 style="font-size: 16pt; font-weight: 900; margin: 0 0 10px 0; color: #111111; text-transform: uppercase;">VIKRAM FANCY STORE (VFS) PRODUCT PHOTO SLIP</h2>
      
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px; border-bottom: 2px solid #D4AF37; padding-bottom: 10px; margin-bottom: 15px; font-size: 9.5pt; font-weight: 700; color: #333333;">
        <div>
          <div>BILLED FROM : Vikram Fancy Store (VFS) / VFS Jewels | <strong>GSTIN: 33AAFVC8491A1ZX</strong></div>
          <div style="margin-top: 4px;">INV . NO : INV-${(order.id || '2034').replace('#', '')}</div>
        </div>
        <div>
          <div>BILLED TO : ${escapeHtml(order.name || 'Valued Customer')} (${escapeHtml(order.phone || 'N/A')}) ${order.gstNumber || order.gstin ? `| <strong>GSTIN: ${escapeHtml(order.gstNumber || order.gstin)}</strong>` : ''}</div>
          <div style="margin-top: 4px;">ORDER NO : ${escapeHtml(order.id || '#VFS-98407')}</div>
        </div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
        ${productCardsHtml}
      </div>
    </div>
  `;

  wrapper.appendChild(tempDiv);
  document.body.appendChild(wrapper);

  const opt = {
    margin:       0.2,
    filename:     `VFS_PhotoSlip_${(order.id || '2034').replace('#', '')}.pdf`,
    image:        { type: 'jpeg', quality: 0.98 },
    html2canvas:  { scale: 2, useCORS: true, logging: false },
    jsPDF:        { unit: 'in', format: 'letter', orientation: 'portrait' }
  };

  try {
    await html2pdf().set(opt).from(tempDiv).save();
    adminToast("Product Photo Slip downloaded successfully!");
  } catch (err) {
    console.error("Photo Slip generation error:", err);
    adminToast("Error generating Photo Slip PDF", "error");
  } finally {
    document.body.removeChild(wrapper);
  }
};



// ── Reload Action ──
$('#btnReload').addEventListener('click', () => {
  loadDashboard();
  adminToast('Dashboard synchronization complete! 🔄');
});

// ── TAB 2: CATALOG UPLOADER WIZARD ──

// Trigger file search
$('#dropzone').addEventListener('click', (e) => {
  if (e.target !== $('#productImages')) {
    $('#productImages').click();
  }
});

// Handle drag events
$('#dropzone').addEventListener('dragover', (e) => {
  e.preventDefault();
  $('#dropzone').style.borderColor = 'var(--color-secondary)';
});

$('#dropzone').addEventListener('dragleave', () => {
  $('#dropzone').style.borderColor = 'var(--color-border)';
});

$('#dropzone').addEventListener('drop', (e) => {
  e.preventDefault();
  $('#dropzone').style.borderColor = 'var(--color-border)';
  
  const files = e.dataTransfer.files;
  if (files.length > 0) {
    handleSelectedFiles(files);
  }
});

$('#productImages').addEventListener('change', (e) => {
  const files = e.target.files;
  if (files.length > 0) {
    handleSelectedFiles(files);
  }
});

// Convert uploaded files to base64 object arrays
async function handleSelectedFiles(files) {
  uploadedFilesData = [];
  const previewContainer = $('#previewImages');
  previewContainer.innerHTML = '';
  
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    try {
      const base64 = await compressImage(file, 800, 0.75);
      uploadedFilesData.push({ name: file.name, base64: base64, file: file });
      
      // Render thumbnails
      const img = document.createElement('img');
      img.src = base64;
      previewContainer.appendChild(img);
    } catch (e) {
      console.error("Error reading file:", e);
    }
  }
  
  if (uploadedFilesData.length === 1) {
    // Exactly 1 file: build single form automatically
    currentWizardMode = 'gallery';
    renderSingleProductForm();
  } else if (uploadedFilesData.length > 1) {
    // Multi-files: open Choice Modal prompt
    $('#wizardSelectedCount').textContent = uploadedFilesData.length;
    $('#wizardModal').classList.add('active');
  }
}

function compressImage(file, maxDim = 800, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (e) => {
      const img = new Image();
      img.src = e.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        
        if (width > height) {
          if (width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = err => reject(err);
    };
    reader.onerror = err => reject(err);
  });
}

// Choice Modal buttons
$('#choiceGallery').addEventListener('click', () => {
  currentWizardMode = 'gallery';
  $('#wizardModal').classList.remove('active');
  renderSingleProductForm();
});

$('#choiceSplit').addEventListener('click', () => {
  currentWizardMode = 'split';
  $('#wizardModal').classList.remove('active');
  renderBulkProductsForm();
});

// ── CATEGORIES MANAGEMENT ──
window.BASE_CATEGORIES = ['kadas', 'chains', 'bracelets', 'earrings', 'necklaces'];
window._vfsAdminCloudCategories = [];
window._vfsAdminDeletedCategories = [];

window.getAllAdminCategories = function() {
  const catSet = new Set();
  
  // Excluded system & invalid category keys
  const excluded = new Set(['all', 'bestsellers', 'offer_stock', 'sale', 'uncategorized', 'none', '', 'null', 'undefined']);
  
  // Deleted categories blacklist (to prevent stale products or cache from resurrecting removed categories)
  let deletedCats = [];
  try {
    const delStored = localStorage.getItem('vfs_deleted_categories');
    if (delStored) deletedCats = JSON.parse(delStored);
  } catch(e) {}
  if (Array.isArray(window._vfsAdminDeletedCategories)) {
    window._vfsAdminDeletedCategories.forEach(d => { if (d) deletedCats.push(d); });
  }
  deletedCats.forEach(d => {
    if (d) excluded.add(String(d).trim().toLowerCase());
  });
  
  // 1. Standard base categories in fixed order
  window.BASE_CATEGORIES.forEach(c => {
    const clean = c.toLowerCase();
    if (!excluded.has(clean)) catSet.add(clean);
  });
  
  // 2. Custom categories from local storage
  try {
    const local = localStorage.getItem('vfs_custom_categories');
    if (local) {
      const parsed = JSON.parse(local);
      if (Array.isArray(parsed)) {
        parsed.forEach(c => {
          if (c) {
            const clean = String(c).trim().toLowerCase();
            if (clean && !excluded.has(clean)) catSet.add(clean);
          }
        });
      }
    }
  } catch(e) {}
  
  // 3. Custom categories from Firestore cloud memory
  if (Array.isArray(window._vfsAdminCloudCategories)) {
    window._vfsAdminCloudCategories.forEach(c => {
      if (c) {
        const clean = String(c).trim().toLowerCase();
        if (clean && !excluded.has(clean)) catSet.add(clean);
      }
    });
  }
  
  // 4. Any categories from products currently in catalog
  const catalog = getAdminCatalog();
  if (Array.isArray(catalog)) {
    catalog.forEach(p => {
      if (p && p.cat) {
        const clean = String(p.cat).trim().toLowerCase();
        if (clean && !excluded.has(clean)) {
          catSet.add(clean);
        }
      }
    });
  }
  
  const list = Array.from(catSet).filter(c => c && !excluded.has(c));
  const standardOrder = ['kadas', 'chains', 'bracelets', 'earrings', 'necklaces'];
  list.sort((a, b) => {
    const idxA = standardOrder.indexOf(a);
    const idxB = standardOrder.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });
  
  return list;
};

window.formatAdminCategoryLabel = function(cat) {
  const map = {
    'kadas': 'Kadas',
    'chains': 'Chains',
    'bracelets': 'Bracelets',
    'earrings': 'Earrings',
    'earings': 'Earrings',
    'necklaces': 'Necklaces',
    'offer_stock': 'Offer Stock (Special)'
  };
  const key = String(cat || '').trim().toLowerCase();
  if (map[key]) return map[key];
  return key.replace(/[-_]/g, ' ').split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
};

window.getCategoryOptionsHtml = function(selectedCat) {
  const categories = window.getAllAdminCategories();
  const selKey = String(selectedCat || '').trim().toLowerCase();
  return categories.map(cat => `
    <option value="${cat}" ${cat === selKey ? 'selected' : ''}>${window.formatAdminCategoryLabel(cat)}</option>
  `).join('');
};

window.renderAdminCategoryChips = function() {
  const container = document.getElementById('adminCategoryChips');
  if (!container) return;
  
  const categories = window.getAllAdminCategories();
  const catalog = getAdminCatalog();
  
  const countBadge = document.getElementById('adminCategoriesCountBadge');
  if (countBadge) {
    countBadge.textContent = `${categories.length} Categories Live`;
  }
  
  container.innerHTML = categories.map(cat => {
    const isBase = window.BASE_CATEGORIES.includes(cat);
    const count = catalog.filter(p => String(p.cat || '').toLowerCase() === cat).length;
    const label = window.formatAdminCategoryLabel(cat);
    
    if (isBase) {
      return `
        <div style="background:#1e293b; border:1px solid #334155; padding:6px 14px; border-radius:20px; font-size:1.15rem; display:inline-flex; align-items:center; gap:8px; color:#f8fafc;">
          <span style="font-weight:600;">${label}</span>
          <span style="background:#0f172a; padding:2px 8px; border-radius:10px; font-size:1rem; color:#94a3b8; font-weight:700;">${count} items</span>
        </div>
      `;
    } else {
      return `
        <div style="background:rgba(212,175,55,0.12); border:1px solid rgba(212,175,55,0.35); padding:6px 14px; border-radius:20px; font-size:1.15rem; display:inline-flex; align-items:center; gap:8px; color:#D4AF37;">
          <span style="font-weight:700;">✨ ${label}</span>
          <span style="background:rgba(0,0,0,0.3); padding:2px 8px; border-radius:10px; font-size:1rem; color:#fcd34d; font-weight:700;">${count} items</span>
          <button type="button" onclick="deleteCustomCategoryFromAdmin('${cat}')" title="Delete custom category" style="background:none; border:none; color:#ef4444; cursor:pointer; font-size:1.2rem; font-weight:bold; line-height:1; padding:0 2px; margin-left:2px; display:inline-flex; align-items:center;">✕</button>
        </div>
      `;
    }
  }).join('');
};

window.addNewCategoryFromAdmin = async function() {
  const input = document.getElementById('adminNewCategoryInput');
  if (!input) return;
  const rawVal = input.value.trim();
  if (!rawVal) {
    adminToast('Please enter a category name', 'error');
    input.focus();
    return;
  }
  
  const cleanCat = rawVal.toLowerCase().replace(/collection$/i, '').trim();
  if (!cleanCat) {
    adminToast('Please enter a valid category name', 'error');
    return;
  }
  
  const existing = window.getAllAdminCategories();
  if (existing.includes(cleanCat)) {
    adminToast(`Category "${window.formatAdminCategoryLabel(cleanCat)}" already exists!`, 'warning');
    input.value = '';
    return;
  }
  
  await registerAndSaveNewCategory(cleanCat);
  input.value = '';
  adminToast(`Category "${window.formatAdminCategoryLabel(cleanCat)}" is now live on the website! 🌸`);
};

window.closeDeleteCategoryModal = function() {
  const modal = document.getElementById('deleteCategoryModal');
  if (modal) modal.style.display = 'none';
  window._pendingCategoryDelete = null;
};

window.deleteCustomCategoryFromAdmin = async function(cat) {
  cat = String(cat || '').trim().toLowerCase();
  if (!cat) return;
  
  const catalog = getAdminCatalog();
  const affectedProducts = catalog.filter(p => String(p.cat || p.category || '').trim().toLowerCase() === cat);
  const prodCount = affectedProducts.length;
  const label = window.formatAdminCategoryLabel(cat);
  
  const confirmMsg = prodCount > 0
    ? `Are you sure you want to remove category "${label}" and permanently DELETE the ${prodCount} product(s) in this category?`
    : `Are you sure you want to remove category "${label}"?`;
    
  if (!confirm(confirmMsg)) {
    return;
  }
  
  await executeCategoryDeletion(cat, 'delete_products', null, affectedProducts);
};

async function executeCategoryDeletion(cat, action, targetCat, affectedProducts) {
  cat = String(cat || '').trim().toLowerCase();
  let catalog = [...getAdminCatalog()];
  const label = window.formatAdminCategoryLabel(cat);
  
  const isMatch = (p) => {
    if (!p) return false;
    const c = String(p.cat || p.category || '').trim().toLowerCase();
    return c === cat;
  };
  
  const matches = catalog.filter(isMatch);
  const idsToDelete = new Set(matches.map(p => String(p.id)));
  const skusToDelete = new Set(matches.map(p => String(p.sku)));
  
  // 1. Process Affected Products — Permanently Remove from Local Catalog
  catalog = catalog.filter(p => !isMatch(p) && !idsToDelete.has(String(p.id)) && !skusToDelete.has(String(p.sku)));
  window.VFS_PRODUCTS_CACHE = catalog;
  if (Array.isArray(DEFAULT_PRODUCTS)) {
    DEFAULT_PRODUCTS = DEFAULT_PRODUCTS.filter(p => !isMatch(p) && !idsToDelete.has(String(p.id)) && !skusToDelete.has(String(p.sku)));
  }
  
  // Remove from Stock Cache & DOM
  matches.forEach(p => {
    delete window.VFS_STOCK_CACHE[p.id];
    delete window.VFS_STOCK_CACHE[String(p.id)];
    const cardEl = document.getElementById(`prodCard_${p.id}`) || document.querySelector(`[data-product-id="${p.id}"]`);
    if (cardEl) cardEl.remove();
  });
  
  // Save Updated Catalog to Local Storage
  try {
    localStorage.setItem('vfs_custom_products', JSON.stringify(catalog));
    localStorage.setItem('vfs_products', JSON.stringify(catalog));
  } catch(e) {}
  
  // 2. Remove from Custom Categories
  let custom = [];
  try {
    const local = localStorage.getItem('vfs_custom_categories');
    if (local) custom = JSON.parse(local);
  } catch(e) {}
  custom = custom.filter(c => String(c).trim().toLowerCase() !== cat);
  localStorage.setItem('vfs_custom_categories', JSON.stringify(custom));
  window._vfsAdminCloudCategories = custom;
  
  // 3. Add to Deleted Categories Blacklist (prevents ghosts from resurrecting)
  let deletedCats = [];
  try {
    const delStored = localStorage.getItem('vfs_deleted_categories');
    if (delStored) deletedCats = JSON.parse(delStored);
  } catch(e) {}
  if (!deletedCats.map(c => String(c).trim().toLowerCase()).includes(cat)) {
    deletedCats.push(cat);
  }
  localStorage.setItem('vfs_deleted_categories', JSON.stringify(deletedCats));
  window._vfsAdminDeletedCategories = deletedCats;
  
  // 4. Cloud Deletion: Deep sweep in Firestore Cloud
  if (window.VFS_CLOUD_ACTIVE && window.db) {
    try {
      // Direct delete by ID
      for (const p of matches) {
        await window.db.collection('products').doc(String(p.id)).delete().catch(() => {});
        await window.db.collection('product_stock').doc(String(p.id)).delete().catch(() => {});
      }
      // Query Firestore for any products tagged with this category and delete them
      const snap = await window.db.collection('products').get();
      const batch = window.db.batch();
      let deleteCount = 0;
      snap.forEach(doc => {
        const d = doc.data() || {};
        const pCat = String(d.cat || d.category || '').trim().toLowerCase();
        if (pCat === cat || idsToDelete.has(String(d.id)) || idsToDelete.has(String(doc.id))) {
          batch.delete(doc.ref);
          batch.delete(window.db.collection('product_stock').doc(doc.id));
          deleteCount++;
        }
      });
      if (deleteCount > 0) {
        await batch.commit();
        console.log(`🔥 Firestore: Deleted ${deleteCount} product documents in category "${cat}"`);
      }
      
      // Update settings/categories doc
      await window.db.collection('settings').doc('categories').set({
        list: custom,
        deleted: deletedCats,
        updatedAt: Date.now()
      }, { merge: true });
    } catch(cloudErr) {
      console.warn("Cloud category and product deletion warning:", cloudErr);
    }
  }
  
  // 5. Close modal if open
  window.closeDeleteCategoryModal();
  
  // 6. Refresh UI
  window.renderAdminCategoryChips();
  if (typeof renderSearchCatalog === 'function') {
    renderSearchCatalog();
  }
  adminToast(`Category "${label}" and its product(s) deleted! 🗑️`);
}

async function registerAndSaveNewCategory(cleanCat) {
  let custom = [];
  try {
    const local = localStorage.getItem('vfs_custom_categories');
    if (local) custom = JSON.parse(local);
  } catch(e) {}
  
  if (!custom.map(c => String(c).toLowerCase()).includes(cleanCat)) {
    custom.push(cleanCat);
  }
  
  // If it was previously marked deleted, un-blacklist it
  let deletedCats = [];
  try {
    const delStored = localStorage.getItem('vfs_deleted_categories');
    if (delStored) deletedCats = JSON.parse(delStored);
  } catch(e) {}
  deletedCats = deletedCats.filter(c => String(c).trim().toLowerCase() !== cleanCat);
  localStorage.setItem('vfs_deleted_categories', JSON.stringify(deletedCats));
  window._vfsAdminDeletedCategories = deletedCats;
  
  localStorage.setItem('vfs_custom_categories', JSON.stringify(custom));
  window._vfsAdminCloudCategories = custom;
  
  if (window.VFS_CLOUD_ACTIVE && window.db) {
    try {
      await window.db.collection('settings').doc('categories').set({
        list: custom,
        deleted: deletedCats,
        updatedAt: Date.now()
      }, { merge: true });
    } catch(e) {
      console.error("Error saving categories to Firestore:", e);
    }
  }
  
  window.renderAdminCategoryChips();
}

function setupRealtimeAdminCategoriesListener() {
  if (!window.db || window._vfsAdminCategoriesListenerActive) return;
  window._vfsAdminCategoriesListenerActive = true;
  try {
    window.db.collection('settings').doc('categories').onSnapshot(doc => {
      if (doc && doc.exists) {
        const data = doc.data() || {};
        let list = Array.isArray(data.list) ? data.list : [];
        let deleted = Array.isArray(data.deleted) ? data.deleted : [];
        
        // Always strip deleted categories from cloud memory list
        const delSet = new Set(deleted.map(d => String(d).trim().toLowerCase()));
        list = list.filter(c => !delSet.has(String(c).trim().toLowerCase()));
        
        window._vfsAdminCloudCategories = list;
        window._vfsAdminDeletedCategories = deleted;
        try {
          localStorage.setItem('vfs_custom_categories', JSON.stringify(list));
          localStorage.setItem('vfs_deleted_categories', JSON.stringify(deleted));
        } catch(e) {}
        
        if (typeof window.renderAdminCategoryChips === 'function') {
          window.renderAdminCategoryChips();
        }
      }
    }, err => {
      console.warn("Admin categories listener note:", err);
    });
  } catch(e) {}
}

window.toggleCustomCategoryInput = function(prefix, select) {
  const isBulk = prefix.startsWith('bulk_');
  const targetId = isBulk ? `bulkCustomCategory_${prefix.split('_')[1]}` : `${prefix}CustomCategory`;
  const input = document.getElementById(targetId);
  if (input) {
    if (select.value === '__new__') {
      input.style.display = 'block';
      input.required = true;
      input.focus();
    } else {
      input.style.display = 'none';
      input.required = false;
      input.value = '';
    }
  }
};

function renderSingleProductForm() {
  const container = $('#wizardFieldsContainer');
  container.innerHTML = `
    <div class="form-group-full" style="background:var(--color-surface-dark); border:1px solid var(--color-border); padding:20px; border-radius:var(--rounded-md);">
      <h3 style="color:var(--color-secondary);margin-bottom:16px;">Product Specifications</h3>
      <div class="form-inputs-grid">
        <div class="form-group">
          <label>Product Title</label>
          <input type="text" id="singTitle" placeholder="e.g. Dainty CZ Halo Studs" required>
        </div>
        <div class="form-group">
          <label>Category</label>
          <select id="singCategory" onchange="toggleCustomCategoryInput('sing', this)" required>
            ${window.getCategoryOptionsHtml()}
            <option value="__new__">+ Add New Category</option>
          </select>
        </div>
        <div class="form-group">
          <label>Featured Section / Tag</label>
          <select id="singBadge">
            <option value="">None (Standard Catalog)</option>
            <option value="Best Seller">🔥 Best Seller</option>
            <option value="New Arrival">✨ New Arrival</option>
            <option value="Offer Stock">🏷️ Offer Stock / Sale</option>
            <option value="Featured">⭐ Featured</option>
          </select>
          <input type="text" id="singCustomCategory" placeholder="Enter Category Name" style="display:none; margin-top:8px;">
        </div>
        <div class="form-group">
          <label>Retail Price (₹)</label>
          <input type="number" id="singPrice" placeholder="e.g. 799" required>
        </div>
        <div class="form-group">
          <label>Wholesale Price (₹)</label>
          <input type="number" id="singWsPrice" placeholder="e.g. 479 (Defaults to 60%)">
        </div>
        <div class="form-group">
          <label>MOQ</label>
          <input type="number" id="singMoq" placeholder="e.g. 1" min="1" value="1" required>
        </div>
        <div class="form-group">
          <label>Stock</label>
          <input type="number" id="singStock" placeholder="e.g. 5" min="0" value="5" required>
        </div>
        <div class="form-group form-group-full">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <label style="margin:0;">Product Description</label>
            <button type="button" class="btn-text-action" onclick="triggerAutoDesc('sing')" style="background:none; border:none; color:var(--color-secondary); font-size:1.15rem; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; font-family:var(--font-body);">✨ Auto-Generate</button>
          </div>
          <textarea id="singDesc" rows="4" placeholder="Upgrade your style with this handcrafted VFS collection..." required></textarea>
        </div>
      </div>
    </div>
  `;
  $('#btnSaveProducts').disabled = false;
}

function renderBulkProductsForm() {
  const container = $('#wizardFieldsContainer');
  container.innerHTML = '';
  
  uploadedFilesData.forEach((fileObj, idx) => {
    const card = document.createElement('div');
    card.className = 'bulk-product-input-card';
    card.innerHTML = `
      <div class="bulk-card-img">
        <img src="${fileObj.base64}" alt="Bulk Image Preview">
        <p style="font-size:1rem;color:var(--color-muted);margin-top:4px;text-align:center;max-width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${fileObj.name}</p>
      </div>
      <div class="form-inputs-grid">
        <div class="form-group">
          <label>Title (Product ${idx+1})</label>
          <input type="text" class="bulk-title" data-idx="${idx}" placeholder="e.g. Classic Ring Type" required>
        </div>
        <div class="form-group">
          <label>Category</label>
          <select class="bulk-category" data-idx="${idx}" onchange="toggleCustomCategoryInput('bulk_${idx}', this)" required>
            ${window.getCategoryOptionsHtml()}
            <option value="__new__">+ Add New Category</option>
          </select>
          <input type="text" class="bulk-custom-category" id="bulkCustomCategory_${idx}" placeholder="Enter Category Name" style="display:none; margin-top:8px;">
        </div>
        <div class="form-group">
          <label>Retail Price (₹)</label>
          <input type="number" class="bulk-price" data-idx="${idx}" placeholder="Retail ₹" required>
        </div>
        <div class="form-group">
          <label>Wholesale Price (₹)</label>
          <input type="number" class="bulk-ws-price" data-idx="${idx}" placeholder="Wholesale ₹">
        </div>
        <div class="form-group">
          <label>MOQ</label>
          <input type="number" class="bulk-moq" data-idx="${idx}" placeholder="MOQ" min="1" value="1" required>
        </div>
        <div class="form-group">
          <label>Stock</label>
          <input type="number" class="bulk-stock" data-idx="${idx}" placeholder="Stock" min="0" value="5" required>
        </div>
        <div class="form-group form-group-full">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <label style="margin:0;">Product Description</label>
            <button type="button" class="btn-text-action" onclick="triggerAutoDesc('bulk', ${idx})" style="background:none; border:none; color:var(--color-secondary); font-size:1.15rem; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; font-family:var(--font-body);">✨ Auto-Generate</button>
          </div>
          <textarea class="bulk-desc" data-idx="${idx}" rows="2" placeholder="Handcrafted premium quality..." required></textarea>
        </div>
      </div>
    `;
    container.appendChild(card);
  });
  
  $('#btnSaveProducts').disabled = false;
}

// Save form values to LocalStorage custom products
// Save form values to LocalStorage/Firestore custom products
$('#productForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const saveBtn = $('#btnSaveProducts');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving products...';
  
  const customProductsList = getAdminCatalog();
  const newProducts = [];
  
  // Upload to Cloudinary if active
  if (window.VFS_CLOUD_ACTIVE && window.VFS_CONFIG.cloudinary && window.VFS_CONFIG.cloudinary.cloudName && !window.VFS_CONFIG.cloudinary.cloudName.startsWith("YOUR_")) {
    try {
      saveBtn.textContent = 'Uploading to Cloudinary...';
      const urls = await Promise.all(
        uploadedFilesData.map(f => window.uploadToCloudinary(f.file))
      );
      uploadedFilesData.forEach((f, idx) => {
        f.cloudinaryUrl = urls[idx];
      });
    } catch (err) {
      console.error("Cloudinary upload failed:", err);
      adminToast('Cloudinary upload failed. Falling back to Base64 data.', 'error');
    }
  }
  
  if (currentWizardMode === 'gallery') {
    // Gallery mode: Save exactly one product
    const mainImg = uploadedFilesData[0].cloudinaryUrl || uploadedFilesData[0].base64;
    const imagesList = uploadedFilesData.map(f => f.cloudinaryUrl || f.base64);
    
    // Resolve Category
    const catSelect = $('#singCategory');
    let category = catSelect.value;
    if (category === '__new__') {
      category = $('#singCustomCategory').value.trim().toLowerCase();
      if (category) {
        await registerAndSaveNewCategory(category);
      }
    }
    
    const retailPrice = +$('#singPrice').value;
    const wsPrice = +$('#singWsPrice').value || Math.round(retailPrice * 0.6);
    const moqVal = parseInt($('#singMoq').value) || 1;
    const stockVal = parseInt($('#singStock').value) || 5;

    const productSku = generateSKU();
    const productId = parseInt(productSku.replace('SN-', ''));
    const singProd = {
      id: productId,
      sku: productSku,
      name: $('#singTitle').value.trim(),
      cat: category,
      meta: 'Imitation Jewellery',
      price: retailPrice,
      mrp: retailPrice,
      wholesalePrice: wsPrice,
      moq: moqVal,
      desc: $('#singDesc').value.trim(),
      stock: stockVal,
      img: mainImg,
      imgs: imagesList,
      rating: parseFloat((4.5 + Math.random() * 0.5).toFixed(1)),
      reviews: Math.floor(50 + Math.random() * 200),
      badge: 'New'
    };
    newProducts.push(singProd);

    // Save stock directly
    await window.VFS_DB.saveProductStock(productId, stockVal);
    window.VFS_STOCK_CACHE[productId] = stockVal;
    
  } else if (currentWizardMode === 'split') {
    // Split mode: Save each photo as a separate product
    const titles = $$('.bulk-title');
    const categories = $$('.bulk-category');
    const prices = $$('.bulk-price');
    const wsPrices = $$('.bulk-ws-price');
    const moqs = $$('.bulk-moq');
    const stocks = $$('.bulk-stock');
    const descs = $$('.bulk-desc');
    
    const stockSaves = uploadedFilesData.map(async (fileObj, idx) => {
      // Resolve Category for this row
      const catSelect = categories[idx];
      let category = catSelect.value;
      if (category === '__new__') {
        category = document.getElementById(`bulkCustomCategory_${idx}`).value.trim().toLowerCase();
        if (category) {
          await registerAndSaveNewCategory(category);
        }
      }
      
      const retailPrice = +prices[idx].value;
      const wsPrice = +wsPrices[idx].value || Math.round(retailPrice * 0.6);
      const moqVal = parseInt(moqs[idx].value) || 1;
      const rawBulkStock = parseInt(stocks[idx].value, 10);
      const stockVal = isNaN(rawBulkStock) ? 0 : Math.max(0, rawBulkStock);

      const productSku = generateSKU(idx);
      const productId = parseInt(productSku.replace('SN-', ''));
      const mainImg = fileObj.cloudinaryUrl || fileObj.base64;
      const prod = {
        id: productId,
        sku: productSku,
        name: titles[idx].value.trim(),
        cat: category,
        meta: 'Imitation Jewellery',
        price: retailPrice,
        mrp: retailPrice,
        wholesalePrice: wsPrice,
        moq: moqVal,
        stock: stockVal,
        desc: descs[idx].value.trim(),
        img: mainImg,
        imgs: [mainImg],
        rating: parseFloat((4.5 + Math.random() * 0.5).toFixed(1)),
        reviews: Math.floor(50 + Math.random() * 200),
        badge: ''
      };
      newProducts.push(prod);

      // Save stock directly
      await window.VFS_DB.saveProductStock(productId, stockVal);
      window.VFS_STOCK_CACHE[productId] = stockVal;
    });
    await Promise.all(stockSaves);
  }
  
  // Merge and save via DB wrapper
  const mergedProducts = [...customProductsList, ...newProducts];
  await window.VFS_DB.saveProductsList(mergedProducts);
  
  // Refresh catalog cache
  window.VFS_PRODUCTS_CACHE = mergedProducts;
  
  adminToast(`Successfully added ${newProducts.length} product(s) to catalog! 🌸`);
  
  // Reset Form
  $('#productForm').reset();
  $('#previewImages').innerHTML = '';
  $('#wizardFieldsContainer').innerHTML = '';
  uploadedFilesData = [];
  currentWizardMode = null;
  
  // Refresh view
  renderSearchCatalog();
  await loadDashboard();
});

// ── Outbound SMS Dispatch Logs & Device Client triggers ──
// (Uses unified escaped logSimulatedSMS definition below)

window.sendSMSNotification = async function(orderId, stage) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (!order) return;
  
  let msg = '';
  if (stage === 'placed') {
    msg = `VFS Jewels: Thank you for your order! Order ID: ${order.id}. Total: ${fmt(order.total)}. Complete payment to process.`;
  } else if (stage === 'paid') {
    msg = `VFS Jewels: Payment confirmed for Order ${order.id}. Your invoice is ready! Track at https://www.vfsjewels.store/`;
  } else if (stage === 'shipped') {
    msg = `VFS Jewels: Order ${order.id} shipped via ${order.carrier}. Tracking ID: ${order.trackingId}. Track at https://www.vfsjewels.store/`;
  }
  
  // Clean phone
  let cleanPhone = order.phone.replace(/\D/g, '');
  if (cleanPhone.length === 10) cleanPhone = '91' + cleanPhone;
  else if (cleanPhone.startsWith('0') && cleanPhone.length === 11) cleanPhone = '91' + cleanPhone.slice(1);
  
  const modal = $('#smsModal');
  const msgDiv = $('#smsModalMsgText');
  const btnWA = $('#btnSMSWhatsApp');
  const btnNative = $('#btnSMSNative');
  const btnSimulate = $('#btnSMSSimulate');
  const btnClose = $('#closeSMSModal');
  
  msgDiv.textContent = `To: +${cleanPhone}\n\n"${msg}"`;
  modal.classList.add('active');
  
  btnWA.onclick = () => {
    openWhatsAppChat(order.phone, msg);
    logSimulatedSMS(order.phone, `[WhatsApp Notification sent]: "${msg}"`);
    adminToast('WhatsApp Web client launched! 💬');
    modal.classList.remove('active');
  };
  
  btnNative.onclick = () => {
    let cleanSMSPhone = cleanPhone;
    if (!cleanSMSPhone.startsWith('+')) cleanSMSPhone = '+' + cleanSMSPhone;
    const smsUrl = `sms:${cleanSMSPhone}?body=${encodeURIComponent(msg)}`;
    window.open(smsUrl, '_blank');
    logSimulatedSMS(order.phone, `[Device SMS Client opened]: "${msg}"`);
    adminToast('SMS application opened! 📱');
    modal.classList.remove('active');
  };
  
  btnSimulate.onclick = () => {
    logSimulatedSMS(order.phone, `[Simulated SMS sent]: "${msg}"`);
    adminToast('Simulated SMS logged locally! ⚡');
    modal.classList.remove('active');
  };
  
  btnClose.onclick = () => {
    modal.classList.remove('active');
  };
  
  modal.onclick = (e) => {
    if (e.target === modal) modal.classList.remove('active');
  };
};

// ── Startup ──
loadDashboard();
updateHeaderTitles();

// ── Mobile Sidebar Toggle ──
const sidebarEl = document.querySelector('.sidebar');
const hamburgerBtn = $('#btnHamburger');
const sidebarOverlay = $('#sidebarOverlay');

function openMobileSidebar() {
  sidebarEl.classList.add('open');
  sidebarOverlay.classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeMobileSidebar() {
  sidebarEl.classList.remove('open');
  sidebarOverlay.classList.remove('active');
  document.body.style.overflow = '';
}

if (hamburgerBtn) {
  hamburgerBtn.addEventListener('click', openMobileSidebar);
}

if (sidebarOverlay) {
  sidebarOverlay.addEventListener('click', closeMobileSidebar);
}

// Close sidebar when a nav tab is clicked on mobile
$$('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (window.innerWidth <= 768) closeMobileSidebar();
  });
});

// ── Smart Auto-Description Generator ──
function generateProductDescription(title, category) {
  if (!title) return "Please enter a product title first!";
  
  const intros = [
    `Elevate your everyday styling with this premium handcrafted ${title}.`,
    `A timeless masterpiece, the ${title} is meticulously designed to add a touch of sophistication to any look.`,
    `Handcrafted to perfection, this stunning ${title} is the perfect blend of traditional luxury and modern minimalist style.`,
    `Add a touch of elegance to your accessory collection with this gorgeous ${title}.`
  ];
  
  const details = {
    kadas: "Handcrafted with premium gold plating, this designer Kada features a secure closure and a sleek, comfortable fit for all-day wear.",
    chains: "Finely crafted with premium daily-wear styling, this anti-tarnish chain offers high durability and is perfect for standalone wear or layering.",
    rings: "Precision-cast with a comfort-fit inner band, it features a brilliant, multi-faceted CZ crystal centerpiece that captures light beautifully like a real diamond.",
    earrings: "Hand-set with high-clarity Austrian crystals, they feature a lightweight, skin-safe hypoallergenic post designed for comfortable, all-day wear.",
    necklaces: "Featuring a dainty chain paired with a high-finish gold-plated pendant, it is designed for effortless layering.",
    bracelets: "Custom-built with an adjustable link chain for the perfect wrist fit, it boasts a thick, premium 18K gold protective plating."
  };
  
  const catKey = category ? category.toLowerCase() : '';
  const detailText = details[catKey] || "Designed with premium quality materials, it features a luxurious finish suitable for both casual outings and special festive occasions.";
  
  const outers = [
    "Built with hypoallergenic, nickel-free brass alloy and finished with an anti-tarnish protective shield to prevent discoloration.",
    "Comes with our signature anti-tarnish coating to ensure a long-lasting shine, and is 100% skin-safe and nickel-free.",
    "Crafted with anti-allergy metals and coated with a premium anti-tarnish shield to preserve its stunning finish for years to come."
  ];
  
  const taglines = [
    "An ideal gift for anniversaries, birthdays, or special celebrations.",
    "Comes beautifully packaged in a premium VFS jewellery box, ready for gifting.",
    "A versatile fashion statement that transitions seamlessly from office wear to evening glam."
  ];

  const intro = intros[Math.floor(Math.random() * intros.length)];
  const outer = outers[Math.floor(Math.random() * outers.length)];
  const tagline = taglines[Math.floor(Math.random() * taglines.length)];
  
  return `${intro} ${detailText} ${outer} ${tagline}`;
}

window.triggerAutoDesc = function(type, idx) {
  if (type === 'sing') {
    const title = $('#singTitle').value.trim();
    const category = $('#singCategory').value;
    const descEl = $('#singDesc');
    
    if (!title) {
      adminToast('Please enter a Product Title first', 'error');
      return;
    }
    descEl.value = generateProductDescription(title, category);
    adminToast('Description generated!');
  } else if (type === 'bulk') {
    const titleEl = document.querySelector(`.bulk-title[data-idx="${idx}"]`);
    const catEl = document.querySelector(`.bulk-category[data-idx="${idx}"]`);
    const descEl = document.querySelector(`.bulk-desc[data-idx="${idx}"]`);
    
    const title = titleEl ? titleEl.value.trim() : '';
    const category = catEl ? catEl.value : '';
    
    if (!title) {
      adminToast(`Please enter a Title for Product ${idx + 1} first`, 'error');
      return;
    }
    descEl.value = generateProductDescription(title, category);
    adminToast(`Description generated for Product ${idx + 1}!`);
  }
};

// ── VFS Returns Center Administration ──
async function loadReturnQueries() {
  const returnsList = await window.VFS_DB.getReturns();
  const ordersList = await window.VFS_DB.getOrders();

  const container = document.getElementById('listReturns');
  if (!container) return;
  container.innerHTML = '';

  const pendingReturns = returnsList.filter(r => r.status === 'pending');
  const countBadge = document.getElementById('countReturns');
  if (countBadge) {
    countBadge.textContent = pendingReturns.length;
  }

  if (returnsList.length === 0) {
    container.innerHTML = `<div style="text-align:center;color:var(--color-muted);padding:40px 10px;font-size:1.3rem;">No return queries submitted</div>`;
    return;
  }

  // Sort returns by pending first
  returnsList.sort((a, b) => {
    if (a.status === 'pending' && b.status !== 'pending') return -1;
    if (a.status !== 'pending' && b.status === 'pending') return 1;
    return 0;
  });

  returnsList.forEach(ret => {
    renderReturnCard(ret, container, ordersList);
  });
}

function renderReturnCard(ret, container, ordersList) {
  const order = ordersList.find(o => o.id === ret.orderId);

  const card = document.createElement('div');
  card.className = 'order-card return-card';
  if (ret.status !== 'pending') {
    card.classList.add(ret.status === 'approved' ? 'status-approved' : 'status-rejected');
  }

  card.innerHTML = `
    <div class="card-top">
      <span class="order-id">${escapeHtml(ret.id)} (Order: ${escapeHtml(ret.orderId)})</span>
      <span class="order-date">${escapeHtml(ret.date)}</span>
    </div>
    <div class="card-customer">
      <span class="cust-name">Customer Phone: 📞 ${escapeHtml(ret.phone)}</span>
      <span class="cust-details" style="margin-top: 6px; font-size:1.25rem; display:block;"><strong>Reported Defect:</strong> ${escapeHtml(ret.desc)}</span>
    </div>
    
    <!-- Proof Files Preview Grid -->
    <div class="return-proofs-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:16px 0;background:#fafafa;padding:12px;border:1px solid #eee;border-radius:6px;">
      <div style="text-align:center;">
        <span style="font-size:1.05rem;font-weight:700;color:#666;display:block;margin-bottom:6px;text-transform:uppercase;">Invoice Screenshot</span>
        <img src="${ret.invoice}" alt="Invoice Proof" style="max-width:100%;height:140px;object-fit:contain;border:1px solid #ccc;border-radius:4px;cursor:pointer;" onclick="openMediaLightbox('${ret.invoice}', 'img')">
      </div>
      <div style="text-align:center;">
        <span style="font-size:1.05rem;font-weight:700;color:#666;display:block;margin-bottom:6px;text-transform:uppercase;">Unboxing Video</span>
        <video src="${ret.video}" style="max-width:100%;height:140px;background:#000;border-radius:4px;cursor:pointer;" onclick="openMediaLightbox('${ret.video}', 'video')"></video>
        <span style="font-size:0.95rem;color:#777;display:block;margin-top:4px;">(Click to expand and play)</span>
      </div>
    </div>

    <div class="card-prices" style="margin-top:0;">
      <span>Refund Value (Grand Total)</span>
      <strong class="total-amt" style="color:var(--color-secondary);">${order ? fmt(order.total + (order.advanceAdjusted || 0)) : 'N/A'}</strong>
    </div>

    <div class="card-actions" style="margin-top:14px; display:grid; grid-template-columns:1fr 1fr; gap:10px;">
      ${ret.status === 'pending' ? `
        <button class="btn-card-primary" onclick="approveReturnRequest('${ret.id}', ${order ? (order.total + (order.advanceAdjusted || 0)) : 0})" style="background:#27ae60;border-color:#27ae60;">Approve Return</button>
        <button class="btn-card-danger" onclick="rejectReturnRequest('${ret.id}')">Reject Return</button>
        <button class="btn-card-danger" onclick="deleteReturnRequest('${ret.id}')" style="grid-column: 1 / -1; background:#8b0000; border-color:#8b0000; margin-top:4px;">Delete Request</button>
      ` : `
        <div class="return-status-badge ${ret.status}" style="grid-column: 1 / -1; text-align:center; padding:10px; font-weight:800; text-transform:uppercase; border-radius:4px; font-size:1.3rem; margin-bottom:4px;">
          ${ret.status === 'approved' ? '✅ Approved & Points Credited' : '❌ Declined'}
        </div>
        <button class="btn-card-danger" onclick="deleteReturnRequest('${ret.id}')" style="grid-column: 1 / -1; background:#8b0000; border-color:#8b0000;">Delete Request</button>
      `}
    </div>
  `;
  container.appendChild(card);
}

window.openMediaLightbox = function(mediaSrc, type) {
  const overlay = document.createElement('div');
  overlay.style.position = 'fixed';
  overlay.style.top = '0';
  overlay.style.left = '0';
  overlay.style.width = '100vw';
  overlay.style.height = '100vh';
  overlay.style.background = 'rgba(0,0,0,0.9)';
  overlay.style.zIndex = '99999';
  overlay.style.display = 'flex';
  overlay.style.alignItems = 'center';
  overlay.style.justifyContent = 'center';
  overlay.style.cursor = 'zoom-out';
  
  overlay.onclick = () => overlay.remove();

  if (type === 'img') {
    const img = document.createElement('img');
    img.src = mediaSrc;
    img.style.maxWidth = '90%';
    img.style.maxHeight = '90%';
    img.style.objectFit = 'contain';
    img.style.border = '2px solid #fff';
    img.style.borderRadius = '4px';
    overlay.appendChild(img);
  } else {
    const video = document.createElement('video');
    video.src = mediaSrc;
    video.controls = true;
    video.autoplay = true;
    video.style.maxWidth = '90%';
    video.style.maxHeight = '90%';
    video.style.borderRadius = '4px';
    video.onclick = (e) => e.stopPropagation();
    overlay.appendChild(video);
  }

  document.body.appendChild(overlay);
};

window.approveReturnRequest = async function(retId, orderTotal) {
  const confirmApprove = confirm(`Are you sure you want to approve return request ${retId}? This will credit ₹${orderTotal} worth of points to the customer.`);
  if (!confirmApprove) return;

  const returnsList = await window.VFS_DB.getReturns();
  const retObj = returnsList.find(r => r.id === retId);
  if (!retObj) return;

  // 1. Mark request as approved
  await window.VFS_DB.updateReturn(retId, { status: 'approved' });

  // 2. Add credit points to wallet
  const creditsLedger = await window.VFS_DB.getWalletCredits();
  const currentCredits = creditsLedger[retObj.phone] || 0;
  await window.VFS_DB.saveWalletBalance(retObj.phone, currentCredits + orderTotal);

  // 3. Update order status to returned & returnStatus to approved
  await window.VFS_DB.updateOrder(retObj.orderId, { status: 'returned', returnStatus: 'approved' });

  adminToast(`Return ${retId} approved! Points credited.`);
  await loadDashboard();
  
  // Re-load returns list to reflect approval status instantly
  await loadReturnQueries();

  // 4. Pre-fill WhatsApp message to customer
  const text = `Hi, your return request for order ${retObj.orderId} has been approved. A credit of ₹${orderTotal} points has been successfully added to your VFS wallet account (Phone: ${retObj.phone}). Thank you for shopping with VFS!`;
  openWhatsAppChat(retObj.phone, text);
};

window.rejectReturnRequest = async function(retId) {
  const reason = prompt(`Enter reason for declining return request ${retId}:`, "Video edit detected / Defect not verified");
  if (reason === null) return;

  const returnsList = await window.VFS_DB.getReturns();
  const retObj = returnsList.find(r => r.id === retId);
  if (!retObj) return;

  // 1. Mark request as rejected
  await window.VFS_DB.updateReturn(retId, { status: 'rejected' });

  // 2. Update order returnStatus to rejected
  await window.VFS_DB.updateOrder(retObj.orderId, { returnStatus: 'rejected' });

  adminToast(`Return ${retId} rejected.`);
  await loadDashboard();
  
  // Re-load returns list to reflect rejection status instantly
  await loadReturnQueries();

  // 3. Pre-fill WhatsApp message
  const text = `Hi, your return request for order ${retObj.orderId} was reviewed and could not be approved due to: ${reason}. Please contact us if you have any questions.`;
  openWhatsAppChat(retObj.phone, text);
};

window.deleteReturnRequest = async function(retId) {
  if (!confirm(`Are you sure you want to delete return request ${retId}? This will remove it permanently.`)) return;

  if (window.VFS_CLOUD_ACTIVE) {
    try {
      await window.db.collection('returns').doc(retId).delete();
    } catch(e) {
      console.error("Firestore delete error:", e);
    }
  } else {
    const stored = localStorage.getItem('vfs_returns');
    if (stored) {
      const list = JSON.parse(stored).filter(r => r.id !== retId);
      localStorage.setItem('vfs_returns', JSON.stringify(list));
    }
  }
  adminToast(`Return request ${retId} has been deleted`, 'error');
  await loadReturnQueries();
};

window.checkCustomerWalletCredits = async function() {
  const phone = document.getElementById('walletSearchPhone').value.trim();
  const resultDiv = document.getElementById('walletResult');
  if (!phone || phone.length !== 10) {
    alert('Please enter a valid 10-digit phone number');
    return;
  }
  
  const creditsLedger = await window.VFS_DB.getWalletCredits();
  const credits = creditsLedger[phone] || 0;
  
  resultDiv.style.display = 'block';
  resultDiv.innerHTML = `
    Customer Phone: <strong>+91 ${phone}</strong><br>
    VFS Account Credit Points: <strong style="color:var(--color-secondary);font-size:1.6rem;">${fmt(credits)}</strong>
  `;
};

// Helper: Log outbound SMS simulations locally
function logSimulatedSMS(phone, text) {
  const smsLogBody = $('#smsLogBody');
  if (!smsLogBody) return;
  const placeholder = smsLogBody.querySelector('.sms-log-placeholder');
  if (placeholder) placeholder.remove();
  const time = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.className = 'sms-log-entry';
  entry.innerHTML = `
    <span class="sms-time">${time}</span> to <strong>+91 ${phone}</strong>:<br>
    <span class="sms-text">${escapeHtml(text)}</span>
  `;
  smsLogBody.appendChild(entry);
  smsLogBody.scrollTop = smsLogBody.scrollHeight;
}

window.markOrderDelivered = async function(orderId) {
  const ordersList = await window.VFS_DB.getOrders();
  const order = ordersList.find(o => o.id === orderId);
  if (order) {
    await window.VFS_DB.updateOrder(orderId, { status: 'completed', deliveredAt: Date.now() });
    adminToast(`Order ${orderId} marked as Delivered & completed! 📦✓`);
    
    // Trigger automated WhatsApp delivery notification to customer
    try {
      const authHeaders = await getAdminAuthHeaders();
      fetch('/api/sync-courier-status', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          orderId: order.id,
          targetStatus: 'completed',
          phone: order.phone,
          name: order.name,
          trackingId: order.trackingId || '',
          carrier: order.carrier || 'DTDC'
        })
      });
    } catch(e) {}
    
    await loadDashboard();
  }
};

// ── Order Stage Helper ──
window.advanceOrderStage = async function(orderId, newStatus) {
  await window.VFS_DB.updateOrder(orderId, { status: newStatus });
  adminToast(`Order moved to: ${newStatus.toUpperCase()} ✅`);
  await loadDashboard();
};

// ── Cancel Order ──
window.cancelOrder = async function(orderId) {
  if (!confirm('Cancel this order? This cannot be undone.')) return;
  await window.VFS_DB.updateOrder(orderId, { status: 'cancelled' });
  adminToast('Order cancelled.', 'error');
  await loadDashboard();
};

// ── Customer Database Functions & Realtime Sync ──
window.triggerClearCustomerDatabase = async function() {
  if (!confirm("⚠️ Are you sure you want to CLEAR all Customer Database records from Firestore?\n\nThis will remove all wholesale customer records for a clean fresh start.")) {
    return;
  }
  adminToast("Wiping Customer Database...", "info");
  try {
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      const snap = await window.db.collection('wholesale_users').get();
      const batch = window.db.batch();
      snap.forEach(doc => batch.delete(doc.ref));
      await batch.commit();

      const snapReg = await window.db.collection('wholesale_registrations').get();
      const batchReg = window.db.batch();
      snapReg.forEach(doc => batchReg.delete(doc.ref));
      await batchReg.commit();
    }
    localStorage.removeItem('vfs_wholesale_users');
    adminToast("Customer database completely cleared!", "success");
    await loadCustomers();
  } catch (err) {
    console.error("Error clearing customers:", err);
    adminToast("Clear error: " + err.message, "error");
  }
};

// (Full database reset with typed confirmation is defined below)

let _customerRealtimeSub = null;

// ── Customer Database ──
async function loadCustomers() {
  const custBody = $('#customerTableBody');
  const countEl = $('#countCustomers');
  if (!custBody) return;

  // Set up real-time listener if not already active
  if (window.VFS_CLOUD_ACTIVE && window.db && !_customerRealtimeSub) {
    try {
      _customerRealtimeSub = window.db.collection('wholesale_users').onSnapshot(() => {
        console.log("⚡ Real-time update detected in wholesale_users collection!");
        loadCustomers();
      }, err => console.warn("Customer real-time listener note:", err));
    } catch(subErr) {
      console.warn("Real-time snapshot error:", subErr);
    }
  }

  custBody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:20px;color:#aaa;">Loading...</td></tr>';

  try {
    // 1. Fetch wallet credits map (handles object or array)
    const walletMap = {};
    if (window.VFS_DB && window.VFS_DB.getWalletCredits) {
      try {
        const credits = await window.VFS_DB.getWalletCredits();
        if (credits) {
          if (Array.isArray(credits)) {
            credits.forEach(cr => {
              const pKey = (cr.id || cr.phone || '').replace(/\D/g, '').slice(-10);
              if (pKey) walletMap[pKey] = Number(cr.balance || 0);
            });
          } else if (typeof credits === 'object') {
            Object.keys(credits).forEach(k => {
              const pKey = k.replace(/\D/g, '').slice(-10);
              const val = credits[k];
              const bal = (typeof val === 'object' && val !== null) ? (val.balance ?? 0) : val;
              if (pKey) walletMap[pKey] = Number(bal || 0);
            });
          }
        }
      } catch (wErr) {
        console.warn("Wallet credits fetch warning:", wErr);
      }
    }

    // 2. Fetch orders for spend & phone matching
    const orders = await window.VFS_DB.getOrders();

    // 3. Helper: check if customer has PAID for wholesale access
    // Per policy: Wholesale access is NOT judged on wallet balance.
    // It is recognized strictly by PAYMENT DONE (unlocked: true, paymentStatus === 'paid', razorpayPaymentId, or advancePaid > 0).
    const isCustomerPaid = (c, cleanP) => {
      if (!c) return false;
      if (c.unlocked === true || c.unlocked === 'true') return true;
      const status = String(c.paymentStatus || '').trim().toLowerCase();
      if (['paid', 'accepted', 'captured', 'success', 'completed'].includes(status)) return true;
      if (c.advancePaid && Number(c.advancePaid) > 0) return true;
      if (c.razorpayPaymentId || c.razorpay_payment_id) return true;
      return false;
    };

    // 4. Get all customers from Firestore wholesale_users collection
    let rawCustomers = await window.VFS_DB.getCustomers();

    // Smart deduplication & status merging by clean 10-digit phone number
    const phoneMap = {};
    let customers = [];
    if (rawCustomers && rawCustomers.length > 0) {
      rawCustomers.forEach(c => {
        const cleanP = (c.phone || c.id || '').replace(/\D/g, '').slice(-10);
        if (cleanP && cleanP.length === 10) {
          if (!phoneMap[cleanP]) {
            phoneMap[cleanP] = { ...c, phone: cleanP };
          } else {
            // Merge properties — paid status overrides pending status!
            const existing = phoneMap[cleanP];
            const isPaid = isCustomerPaid(c, cleanP) || isCustomerPaid(existing, cleanP);
            phoneMap[cleanP] = {
              ...existing,
              ...c,
              phone: cleanP,
              name: (c.name && c.name !== 'Wholesale Member') ? c.name : (existing.name || c.name),
              businessName: c.businessName || existing.businessName || c.shopName || existing.shopName,
              paymentStatus: isPaid ? 'paid' : (existing.paymentStatus === 'paid' || c.paymentStatus === 'paid' ? 'paid' : 'pending'),
              unlocked: isPaid,
              advancePaid: isPaid ? Math.max(Number(c.advancePaid) || 0, Number(existing.advancePaid) || 0, 1000) : 0,
              walletBalance: Math.max(Number(c.walletBalance) || 0, Number(existing.walletBalance) || 0),
              registeredAt: existing.registeredAt || c.registeredAt || existing.createTime || c.createTime,
              razorpayPaymentId: c.razorpayPaymentId || existing.razorpayPaymentId || c.razorpay_payment_id || existing.razorpay_payment_id || ''
            };
          }
        } else {
          customers.push(c);
        }
      });
      customers = [...Object.values(phoneMap), ...customers];
    }

    // If no Firestore data, fall back to reading localStorage wholesale customers
    if (!customers || customers.length === 0) {
      const local = localStorage.getItem('vfs_wholesale_users');
      customers = local ? Object.values(JSON.parse(local)) : [];
    }

    if (countEl) countEl.textContent = customers.length;
 
    const searchVal = ($('#custSearchInput')?.value || '').toLowerCase();
    const filtered = customers.filter(c =>
      !searchVal || (c.name || '').toLowerCase().includes(searchVal) || (c.phone || '').includes(searchVal) || (c.email || '').toLowerCase().includes(searchVal)
    );
 
    if (filtered.length === 0) {
      custBody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:#aaa;">No customers found</td></tr>';
      return;
    }

    custBody.innerHTML = filtered.map((c, i) => {
      let phoneDisplay = c.phone || '-';
      const custOrders = orders.filter(o => {
        if (o.uid && c.uid && o.uid === c.uid) return true;
        if (o.phone && c.phone) {
          return o.phone.replace(/\D/g,'').slice(-10) === c.phone.replace(/\D/g,'').slice(-10);
        }
        if (!c.phone && o.name && c.name) {
          return o.name.toLowerCase().trim() === c.name.toLowerCase().trim();
        }
        return false;
      });
      
      // Auto-heal missing phone numbers from orders
      if (phoneDisplay === '-' && custOrders.length > 0) {
        const orderWithPhone = custOrders.find(o => o.phone);
        if (orderWithPhone) {
          phoneDisplay = orderWithPhone.phone;
          const uid = c.uid || c.id;
          if (uid) {
            if (window.db && window.VFS_CLOUD_ACTIVE) {
              window.db.collection('wholesale_users').doc(uid).update({ phone: orderWithPhone.phone })
                .catch(err => console.warn("Auto-healing phone failed:", err));
            }
            const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
            if (mockUsers[uid]) {
              mockUsers[uid].phone = orderWithPhone.phone;
              localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));
            }
          }
        }
      }
      
      const cleanPhoneKey = (phoneDisplay || '').replace(/\D/g, '').slice(-10);

      // Wholesale access strictly recognized by payment done
      const isPaid = isCustomerPaid(c, cleanPhoneKey);

      // Auto-heal Firestore if payment was done but doc still has unlocked: false
      if (isPaid && cleanPhoneKey && (!c.unlocked || c.paymentStatus !== 'paid')) {
        if (window.db && window.VFS_CLOUD_ACTIVE) {
          const healPayload = { unlocked: true, paymentStatus: 'paid' };
          window.db.collection('wholesale_users').doc(cleanPhoneKey).set(healPayload, { merge: true }).catch(() => {});
          window.db.collection('wholesale_users').doc('phone_' + cleanPhoneKey).set(healPayload, { merge: true }).catch(() => {});
          window.db.collection('wholesale_users').doc('91' + cleanPhoneKey).set(healPayload, { merge: true }).catch(() => {});
        }
      }

      // Determine customer wallet balance accurately
      let walletBal = 0;
      if (walletMap[cleanPhoneKey] !== undefined && Number(walletMap[cleanPhoneKey]) > 0) {
        walletBal = Number(walletMap[cleanPhoneKey]);
      } else if (c.walletBalance !== undefined && Number(c.walletBalance) > 0) {
        walletBal = Number(c.walletBalance);
      } else if (isPaid) {
        walletBal = Number(c.advancePaid) || 1000;
      }

      // Robust Joined Date formatting
      const joinedRaw = c.registeredAt || c.createdAt || c.createTime || c.paidAt;
      let joined = '-';
      if (joinedRaw) {
        const d = new Date(Number(joinedRaw) || joinedRaw);
        if (!isNaN(d.getTime())) {
          joined = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'numeric', year: 'numeric' });
        }
      }

      const emailDisplay = c.email || c.userEmail || '-';
      const businessDisplay = c.businessName || c.shopName || c.shop || '-';
      
      // Wholesale Portal Access Status
      let statusHtml = '';
      if (isPaid) {
        statusHtml = `<span style="color:#27AE60; font-weight:700; font-size:1.15rem;">● Unlocked (Paid)</span>`;
      } else {
        statusHtml = `<span style="color:#e67e22; font-weight:600; font-size:1.1rem;">Pending Payment</span>`;
      }

      const waActionHtml = `<button class="btn-card-secondary" onclick="openWaDirectChat('${escapeHtml(phoneDisplay)}', '${escapeHtml(c.name || 'Reseller')}')" style="font-size:1.05rem; padding:6px 12px; border-radius:4px; font-weight:700; cursor:pointer; background:#25d366; color:#fff; border:none;">💬 Chat WhatsApp</button>`;

      return `<tr>
        <td>${i + 1}</td>
        <td><strong>${escapeHtml(c.name || '-')}</strong></td>
        <td><strong style="color:var(--color-primary);">${escapeHtml(phoneDisplay)}</strong></td>
        <td>${escapeHtml(emailDisplay)}</td>
        <td>${escapeHtml(businessDisplay)}</td>
        <td><strong style="color:#D4AF37; font-size:1.2rem;">${fmt(walletBal)}</strong></td>
        <td>${joined}</td>
        <td>${statusHtml}</td>
        <td>${waActionHtml}</td>
      </tr>`;
    }).join('');
 
    // Search live
    const searchInput = $('#custSearchInput');
    if (searchInput && !searchInput._vfsListener) {
      searchInput._vfsListener = true;
      searchInput.addEventListener('input', loadCustomers);
    }
  } catch(e) {
    custBody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:20px;color:#e74c3c;">Error loading customers: ${escapeHtml(e.message)}</td></tr>`;
  }
}
window.loadCustomers = loadCustomers;

// Grant or Revoke Wholesale portal access with 1-click & cloud sync
window.toggleCustomerWholesaleAccess = async function(phone, grant) {
  if (!phone || phone === '-') {
    adminToast("Invalid customer phone number!", "error");
    return;
  }
  const cleanP = String(phone).replace(/\D/g, '').slice(-10);
  if (!cleanP || cleanP.length !== 10) {
    adminToast("Invalid 10-digit mobile number: " + phone, "error");
    return;
  }

  const actionText = grant ? "GRANT wholesale portal access" : "REVOKE wholesale portal access";
  if (!confirm(`Are you sure you want to ${actionText} for customer mobile ${cleanP}?`)) return;

  try {
    const payload = {
      unlocked: grant,
      paymentStatus: grant ? 'paid' : 'pending',
      updatedAt: Date.now()
    };
    if (grant) {
      payload.advancePaid = 1000;
    }

    if (window.VFS_CLOUD_ACTIVE && window.db) {
      const p1 = window.db.collection('wholesale_users').doc(cleanP).set(payload, { merge: true });
      const p2 = window.db.collection('wholesale_users').doc('phone_' + cleanP).set(payload, { merge: true });
      const p3 = window.db.collection('wholesale_users').doc('91' + cleanP).set(payload, { merge: true });
      await Promise.all([p1, p2, p3]);
    }

    // Also update localStorage cache
    try {
      const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
      [cleanP, 'phone_' + cleanP, '91' + cleanP].forEach(k => {
        if (mockUsers[k]) {
          mockUsers[k] = { ...mockUsers[k], ...payload };
        } else if (grant) {
          mockUsers[k] = { phone: cleanP, ...payload };
        }
      });
      localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));
    } catch(lsErr) {
      console.warn("Local storage update error:", lsErr);
    }

    adminToast(grant ? "Wholesale access GRANTED! Customer is now Unlocked. 🎉" : "Wholesale access REVOKED.", grant ? "success" : "info");
    
    // If granted, optionally offer to send WhatsApp welcome message
    if (grant) {
      setTimeout(() => {
        if (confirm(`Would you like to send a Wholesale Welcome WhatsApp message to ${cleanP}?`)) {
          window.sendWelcomeWhatsApp('Valued Partner', cleanP);
        }
      }, 500);
    }

    loadCustomers();
  } catch (err) {
    console.error("Toggle wholesale access error:", err);
    alert("Action failed: " + err.message);
  }
};

// Backwards compatibility alias
window.approveWholesaleUser = async function(uid) {
  return window.toggleCustomerWholesaleAccess(uid, true);
};

window.sendWelcomeWhatsApp = function(name, phone) {
  if (!phone || phone === '-') {
    adminToast('No phone number registered for this customer!', 'error');
    return;
  }
  const cleanPhone = phone.replace(/\D/g, '');
  const prefix = cleanPhone.length === 10 ? '91' : '';
  const finalPhone = prefix + cleanPhone;
  
  const msg = `Hello ${name}, welcome to the VFS Jewels Business Club! 👑 Your wholesale portal has been successfully unlocked. You can now access exclusive wholesale prices, view our premium collections, and place orders. Let us know if you have any questions!`;
  const waLink = `https://wa.me/${finalPhone}?text=${encodeURIComponent(msg)}`;
  window.open(waLink, '_blank');
};

// ── Reports & Analytics ──
async function loadReports() {
  try {
    const orders = await window.VFS_DB.getOrders();
    const timeframeDropdown = $('#reportTimeframe');
    const daysVal = timeframeDropdown ? timeframeDropdown.value : '30';
    // Filter orders by status and date timeframe
    const nowMs = Date.now();
    let daysNum = 30;
    if (daysVal === '60') daysNum = 60;
    else if (daysVal === '90') daysNum = 90;
    else if (daysVal === '365') daysNum = 365;
    else if (daysVal === 'all') daysNum = 1825; // 5 years lifetime

    const cutoffMs = nowMs - daysNum * 24 * 60 * 60 * 1000;

    const paidOrders = orders.filter(o => 
      ['paid','dispatched','delivered','completed','preparing','ready'].includes(o.status) &&
      (!o.createdAt || o.createdAt >= cutoffMs)
    );

    const getOrderTime = (o) => {
      if (o.createdAt) return o.createdAt;
      if (o.date) {
        const parts = o.date.split('/');
        if (parts.length === 3) {
          const day = parseInt(parts[0]);
          const month = parseInt(parts[1]) - 1;
          const year = parseInt(parts[2]);
          return new Date(year, month, day).getTime();
        }
      }
      return 0;
    };

    const getOrderRevenue = (o) => {
      return (o.total || 0) + (o.advanceAdjusted || 0);
    };

    // Re-filter paid orders using parsed timestamp
    const activePaidOrders = orders.filter(o => 
      ['paid','dispatched','delivered','completed','preparing','ready'].includes(o.status) &&
      (getOrderTime(o) >= cutoffMs)
    );

    const totalRevenue = activePaidOrders.reduce((sum, o) => sum + getOrderRevenue(o), 0);
    const avgOrder = activePaidOrders.length ? Math.round(totalRevenue / activePaidOrders.length) : 0;
    const ordersCount = activePaidOrders.length;

    // Dynamic mock conversion rate based on orders count
    const convRate = ordersCount ? Math.min(4.8, (2.1 + (ordersCount % 20) * 0.15)).toFixed(1) + '%' : '0.0%';

    // Update KPI UI elements
    if ($('#dbTotalSales')) $('#dbTotalSales').textContent = fmt(totalRevenue);
    if ($('#dbTotalOrders')) $('#dbTotalOrders').textContent = ordersCount.toLocaleString('en-IN');
    if ($('#dbAvgOrderVal')) $('#dbAvgOrderVal').textContent = fmt(avgOrder);
    if ($('#dbConversionRate')) $('#dbConversionRate').textContent = convRate;

    // Attach timeframe change listener if not already bound
    if (timeframeDropdown && !timeframeDropdown._vfsListener) {
      timeframeDropdown._vfsListener = true;
      timeframeDropdown.addEventListener('change', loadReports);
    }

    // Attach Export Invoices ZIP listener if not already bound
    const exportZipBtn = $('#btnExportInvoicesZip');
    if (exportZipBtn && !exportZipBtn._vfsListener) {
      exportZipBtn._vfsListener = true;
      exportZipBtn.addEventListener('click', async () => {
        await window.exportInvoicesZip(daysVal);
      });
    }

    // ── SVG spline curve chart calculation ──
    const finalSegments = [0, 0, 0, 0, 0];
    const segmentLabels = [];
    const intervalDays = daysNum / 5;

    for (let i = 0; i < 5; i++) {
      const startMs = nowMs - (5 - i) * intervalDays * 24 * 60 * 60 * 1000;
      const endMs = nowMs - (4 - i) * intervalDays * 24 * 60 * 60 * 1000;
      
      const dateLabelObj = new Date(endMs);
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      segmentLabels.push(months[dateLabelObj.getMonth()] + ' ' + dateLabelObj.getDate());

      const segmentOrders = activePaidOrders.filter(o => {
        const t = getOrderTime(o);
        return t >= startMs && t <= endMs;
      });
      finalSegments[i] = segmentOrders.reduce((sum, o) => sum + getOrderRevenue(o), 0);
    }

    const chartValues = finalSegments;

    const xs = [60, 180, 300, 420, 540];
    const maxVal = Math.max(...chartValues, 1000);
    const ys = chartValues.map(val => 170 - (val / maxVal) * 120);

    // Build SVG Path
    let pathD = `M ${xs[0]} ${ys[0]}`;
    for (let i = 0; i < 4; i++) {
      const cp1x = xs[i] + (xs[i+1] - xs[i]) / 2;
      const cp1y = ys[i];
      const cp2x = xs[i+1] - (xs[i+1] - xs[i]) / 2;
      const cp2y = ys[i+1];
      pathD += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${xs[i+1]} ${ys[i+1]}`;
    }
    const areaD = pathD + ` L ${xs[4]} 170 L ${xs[0]} 170 Z`;

    const svgHtml = `
      <svg viewBox="0 0 600 200" class="chart-svg-container" width="100%" height="100%">
        <defs>
          <linearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#B8962F" stop-opacity="0.25"/>
            <stop offset="100%" stop-color="#B8962F" stop-opacity="0.0"/>
          </linearGradient>
        </defs>
        
        <!-- Horizontal Grid Lines -->
        <line x1="40" y1="50" x2="560" y2="50" stroke="#F6F2E8" stroke-width="1"/>
        <line x1="40" y1="90" x2="560" y2="90" stroke="#F6F2E8" stroke-width="1"/>
        <line x1="40" y1="130" x2="560" y2="130" stroke="#F6F2E8" stroke-width="1"/>
        <line x1="40" y1="170" x2="560" y2="170" stroke="#EAE4D3" stroke-width="1.5"/>

        <!-- Area Fill -->
        <path d="${areaD}" fill="url(#chartGrad)" />
        
        <!-- Curve Path Line -->
        <path d="${pathD}" stroke="#B8962F" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round" />
        
        <!-- Data Points (Circles & values) -->
        ${xs.map((x, i) => `
          <circle cx="${x}" cy="${ys[i]}" r="6" fill="#B8962F" stroke="#ffffff" stroke-width="2" />
          <text x="${x}" y="${ys[i] - 12}" font-size="10" font-weight="700" fill="#5C4D3C" text-anchor="middle">${fmt(chartValues[i])}</text>
        `).join('')}
        
        <!-- X-Axis Labels -->
        ${xs.map((x, i) => `
          <text x="${x}" y="190" font-size="11" font-weight="600" fill="#8C8275" text-anchor="middle">${segmentLabels[i]}</text>
        `).join('')}
      </svg>
    `;

    const chartViewport = $('#dbChartViewport');
    if (chartViewport) chartViewport.innerHTML = svgHtml;

    // ── Top Selling Pieces List ──
    const saleCounts = {};
    const productsCache = window.VFS_PRODUCTS_CACHE || [];
    const activePaidOrdersForTop = orders.filter(o => 
      ['paid','dispatched','delivered','completed','preparing','ready'].includes(o.status)
    );
    activePaidOrdersForTop.forEach(o => {
      (o.items || []).forEach(item => {
        if (!saleCounts[item.id]) {
          const cachedProduct = productsCache.find(x => x.id === item.id);
          saleCounts[item.id] = { 
            id: item.id, 
            name: item.name, 
            img: (cachedProduct && cachedProduct.img) || item.img || '', 
            cat: (cachedProduct && cachedProduct.cat) || item.cat || '', 
            price: item.price || 499, 
            count: 0 
          };
        }
        saleCounts[item.id].count += (item.qty || 1);
      });
    });
    
    const top5 = Object.values(saleCounts).sort((a,b) => b.count - a.count).slice(0, 5);
    const topEl = $('#dbTopPiecesList');
    if (topEl) {
      if (top5.length === 0) {
        topEl.innerHTML = '<p style="color:#8C8275; font-size:1.3rem; padding:20px 0; text-align:center;">No product sales recorded yet</p>';
      } else {
        topEl.innerHTML = top5.map((p) => {
          const productTotalRevenue = p.count * p.price;
          const catName = p.cat ? (p.cat.charAt(0).toUpperCase() + p.cat.slice(1)) : 'Collection Pieces';
          const imgUrl = getImgSrc(p.img) || '../assets/placeholder.jpg';
          return `
            <div class="piece-row">
              <div class="piece-left">
                <img class="piece-img" src="${imgUrl}" alt="${escapeHtml(p.name)}">
                <div class="piece-info">
                  <span class="piece-title">${escapeHtml(p.name)}</span>
                  <span class="piece-cat">Collection ${catName}</span>
                </div>
              </div>
              <div class="piece-sales-data">
                <div class="piece-sales-label">Total Units Sold</div>
                <div class="piece-sales-val">${p.count} Units — ${fmt(productTotalRevenue)}</div>
              </div>
            </div>
          `;
        }).join('');
      }
    }
  } catch(e) {
    adminToast('Error loading reports: ' + e.message, 'error');
  }
}
window.loadReports = loadReports;

// ── Export Period Invoices as ZIP ──
window.exportInvoicesZip = async function(daysVal) {
  adminToast("Compiling ZIP invoices archive... 📦");
  try {
    const orders = await window.VFS_DB.getOrders();
    const nowMs = Date.now();
    let daysNum = 30;
    if (daysVal === '60') daysNum = 60;
    else if (daysVal === '90') daysNum = 90;
    else if (daysVal === '365') daysNum = 365;
    else if (daysVal === 'all') daysNum = 1825; // 5 years lifetime

    const cutoffMs = nowMs - daysNum * 24 * 60 * 60 * 1000;
    
    const getOrderTime = (o) => {
      if (o.createdAt) return o.createdAt;
      if (o.date) {
        const parts = o.date.split('/');
        if (parts.length === 3) {
          const day = parseInt(parts[0]);
          const month = parseInt(parts[1]) - 1;
          const year = parseInt(parts[2]);
          return new Date(year, month, day).getTime();
        }
      }
      return 0;
    };

    const periodOrders = orders.filter(o => {
      const t = getOrderTime(o);
      return t >= cutoffMs;
    });

    if (periodOrders.length === 0) {
      adminToast("No orders found in the selected period to export!", "error");
      return;
    }

    adminToast(`Generating ${periodOrders.length} invoice PDFs...`);
    const zip = new JSZip();

    // Generate PDF for each order sequentially
    for (const order of periodOrders) {
      const tempDiv = document.createElement('div');
      tempDiv.style.width = '750px';
      tempDiv.style.background = '#ffffff';
      tempDiv.style.color = '#000000';
      tempDiv.style.padding = '30px';
      tempDiv.style.fontFamily = "'Lato', sans-serif";

      const tableRows = order.items.map((item, idx) => `
        <tr style="border-bottom: 1px solid #eeeeee;">
          <td style="padding: 12px 10px; font-size: 10pt; color: #000000;">${idx + 1}</td>
          <td style="padding: 12px 10px; font-size: 10pt; color: #000000;"><strong>${item.name}</strong><br><span style="font-size:8pt;color:#666">Imitation Fashion Jewellery</span></td>
          <td style="padding: 12px 10px; font-size: 10pt; color: #000000;">${fmt(item.price)}</td>
          <td style="padding: 12px 10px; font-size: 10pt; color: #000000;">${item.qty}</td>
          <td style="padding: 12px 10px; font-size: 10pt; text-align: right; color: #000000;">${fmt(item.price * item.qty)}</td>
        </tr>
      `).join('');

      const subtotal = order.subtotal || (order.items || []).reduce((s, i) => s + (i.price || 0) * (i.qty || 1), 0);
      const shipping = order.shipping || 90;
      const gstAmt = order.gstAmount || 0;
      const advanceAmt = order.advanceAdjusted || order.advanceDeducted || 0;
      const couponAmt = order.couponDiscount || 0;
      const waReferralAmt = order.waReferralDiscount || 0;
      const walletAmt = order.walletDiscount || 0;
      const total = order.total || subtotal;

      let totalsHtml = `
        <tr>
          <td style="padding: 4px 0; color: #000000;">Subtotal:</td>
          <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #000000;">${fmt(subtotal)}</td>
        </tr>
        <tr>
          <td style="padding: 4px 0; color: #000000;">Shipping Fee:</td>
          <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #000000;">${fmt(shipping)}</td>
        </tr>
      `;
      totalsHtml += `<tr><td style="padding: 4px 0; color: #000000;">GST 3% (Inclusive):</td><td style="text-align: right; font-weight: 700; padding: 4px 0; color: #000000;">${fmt(gstAmt || Math.round(subtotal * 0.03))} <span style="font-size: 8pt; color: #666; font-weight: normal;">(Included)</span></td></tr>`;
      if (couponAmt) {
        totalsHtml += `<tr><td style="padding: 4px 0; color: green;">Coupon Discount (${order.couponCode || ''}):</td><td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(couponAmt)}</td></tr>`;
      }
      if (waReferralAmt) {
        totalsHtml += `<tr><td style="padding: 4px 0; color: green;">WhatsApp Referral (1%):</td><td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(waReferralAmt)}</td></tr>`;
      }
      if (advanceAmt) {
        totalsHtml += `<tr><td style="padding: 4px 0; color: green;">Advance Deducted:</td><td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(advanceAmt)}</td></tr>`;
      }
      if (walletAmt) {
        totalsHtml += `<tr><td style="padding: 4px 0; color: green;">Wallet Discount:</td><td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(walletAmt)}</td></tr>`;
      }
      totalsHtml += `
        <tr style="font-size: 11pt; font-weight: 900; border-top: 1px solid #dddddd; color: #000000;">
          <td style="padding: 8px 0 0 0; color: #000000;">Grand Total:</td>
          <td style="text-align: right; padding: 8px 0 0 0; color: #000000;">${fmt(total)}</td>
        </tr>
      `;

      tempDiv.innerHTML = `
        <div style="border: 1px solid #dddddd; padding: 30px; background: #ffffff; color: #000000;">
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #D4AF37; padding-bottom: 20px; margin-bottom: 20px;">
            <div>
              <div style="font-size: 24px; font-weight: 900; letter-spacing: 2px; color: #000000;">VFS JEWELS<span style="color:#D4AF37;">.</span></div>
              <p style="font-size: 8.5pt; color: #666666; margin: 4px 0 0 0;">Handcrafted Premium Imitation Jewellery</p>
            </div>
            <div style="text-align: right; font-size: 9.5pt; line-height: 1.4; color: #000000;">
              <h2 style="color: #D4AF37; text-transform: uppercase; font-size: 16px; margin: 0 0 6px 0;">Invoice</h2>
              <p style="margin: 2px 0;"><strong>Invoice ID:</strong> INV-${order.id.replace('#', '')}</p>
              <p style="margin: 2px 0;"><strong>Order ID:</strong> ${order.id}</p>
              <p style="margin: 2px 0;"><strong>Date:</strong> ${order.date || new Date(order.createdAt).toLocaleDateString('en-IN')}</p>
              </div>
          </div>
          
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 30px; margin-bottom: 35px; font-size: 9.5pt; line-height: 1.5; color: #000000;">
            <div>
              <h4 style="margin: 0 0 6px 0; font-weight: 700; text-transform: uppercase; color: #555555;">Sold By:</h4>
              <strong>VFS Jewels Main Store</strong><br>
              42, 2nd Floor, Natwar Kurpa Complex,<br>
              Narayana Mudali Street, Sowcarpet, George Town,<br>
              Chennai, Tamil Nadu - 600001<br>
              Email: accounts@vfsjewels.store | GSTIN: 33AAFVC8491A1ZX
            </div>
            <div>
              <h4 style="margin: 0 0 6px 0; font-weight: 700; text-transform: uppercase; color: #555555;">Ship To:</h4>
              <strong>${escapeHtml(order.name)}</strong><br>
              Address: ${escapeHtml(order.address)}<br>
              City: ${escapeHtml(order.city)} - ${escapeHtml(order.pincode)}<br>
              Phone: +91 ${escapeHtml(order.phone)}
              ${order.gstNumber ? `<br>GSTIN: ${escapeHtml(order.gstNumber)}` : ''}
            </div>
          </div>
          
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 30px; color: #000000;">
            <thead>
              <tr style="background: #fcfcfc; border-bottom: 2px solid #dddddd;">
                <th style="width: 8%; text-align: left; padding: 10px; font-size: 9pt; text-transform: uppercase; color: #000000;">S.No</th>
                <th style="text-align: left; padding: 10px; font-size: 9pt; text-transform: uppercase; color: #000000;">Description of Goods</th>
                <th style="width: 15%; text-align: left; padding: 10px; font-size: 9pt; text-transform: uppercase; color: #000000;">Rate</th>
                <th style="width: 10%; text-align: left; padding: 10px; font-size: 9pt; text-transform: uppercase; color: #000000;">Qty</th>
                <th style="width: 18%; text-align: right; padding: 10px; font-size: 9pt; text-transform: uppercase; color: #000000;">Amount</th>
              </tr>
            </thead>
            <tbody>
              ${tableRows}
            </tbody>
          </table>
          
          <div style="display: flex; justify-content: flex-end; color: #000000; margin-bottom: 20px;">
            <table style="width: 250px; font-size: 9.5pt; line-height: 1.6; border-collapse: collapse;">
              ${totalsHtml}
            </table>
          </div>
        </div>
      `;

      const opt = {
        margin: 0,
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 1.5, useCORS: true },
        jsPDF: { unit: 'in', format: 'letter', orientation: 'portrait' }
      };

      const pdfBlob = await html2pdf().from(tempDiv).set(opt).output('blob');
      const filename = `Invoice_${order.id.replace('#', '')}.pdf`;
      zip.file(filename, pdfBlob);
    }

    const content = await zip.generateAsync({ type: "blob" });
    const zipFilename = `VFS_Invoices_Last_${daysVal}_Days.zip`;
    
    const link = document.createElement('a');
    link.href = URL.createObjectURL(content);
    link.download = zipFilename;
    link.click();
    
    adminToast("Invoices ZIP exported successfully! 📦", "success");
  } catch(err) {
    console.error("ZIP export failed:", err);
    adminToast("ZIP export failed: " + err.message, "error");
  }
};

// ── Hero Banners & Instagram Reels Manager ──
async function loadBanners() {
  const grid = $('#bannerManagerGrid');
  const countBadge = $('#bannerCountBadge');
  if (!grid) return;
  grid.innerHTML = '<p style="color:#aaa;font-size:1.3rem;padding:20px 0;">Loading banners from cloud...</p>';
  try {
    const banners = await window.VFS_DB.getBanners();
    if (countBadge) countBadge.textContent = banners.length;
    if (!banners || banners.length === 0) {
      grid.innerHTML = `
        <div style="grid-column:1/-1; padding:30px; text-align:center; background:rgba(255,255,255,0.02); border-radius:8px; border:1px dashed #444;">
          <p style="color:#888; font-size:1.3rem; margin:0 0 6px 0;">No custom hero banners uploaded yet.</p>
          <small style="color:#666; font-size:1.1rem;">Storefront is currently displaying default VFS luxury banners. Upload your first custom banner above!</small>
        </div>`;
      return;
    }
    grid.innerHTML = banners.map(b => {
      const dateStr = b.createdAt ? new Date(b.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Active';
      const linkText = b.link ? b.link : '#categories';
      return `
        <div class="banner-manager-card" style="border:1px solid #333; border-radius:8px; overflow:hidden; background:#12151e; box-shadow:0 4px 12px rgba(0,0,0,0.3);">
          <div style="position:relative; width:100%; height:140px; background:#0e1017;">
            <img src="${b.url}" alt="Hero Banner" style="width:100%; height:100%; object-fit:cover; display:block;">
            <span style="position:absolute; top:8px; left:8px; background:rgba(0,0,0,0.75); color:#D4AF37; font-size:1.05rem; padding:2px 8px; border-radius:4px; font-weight:700;">${dateStr}</span>
          </div>
          <div class="banner-manager-card-info" style="padding:12px; display:flex; flex-direction:column; gap:8px;">
            <div style="font-size:1.15rem; color:#aaa; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
              🔗 <span style="color:#fff;">${linkText}</span>
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:4px;">
              <a href="${safeHref(b.url)}" target="_blank" rel="noopener noreferrer" style="color:#D4AF37; font-size:1.15rem; text-decoration:none;">View Full ↗</a>
              <button class="btn-delete-banner" onclick="deleteBanner('${escapeHtml(b.id)}')" style="background:#e74c3c; color:#fff; border:none; border-radius:4px; padding:6px 14px; font-size:1.15rem; font-weight:700; cursor:pointer;">Delete 🗑️</button>
            </div>
          </div>
        </div>`;
    }).join('');
  } catch (err) {
    console.error("Error loading banners:", err);
    grid.innerHTML = `<p style="color:#e74c3c; font-size:1.3rem;">Failed to load banners: ${escapeHtml(err.message)}</p>`;
  }
}
window.loadBanners = loadBanners;

window.deleteBanner = async function(bannerId) {
  if (!confirm('Are you sure you want to delete this hero banner? It will be removed from the live homepage immediately.')) return;
  adminToast('Deleting banner...', 'info');
  try {
    await window.VFS_DB.deleteBanner(bannerId);
    adminToast('Banner deleted successfully! Storefront updated. ✅');
    loadBanners();
  } catch (err) {
    adminToast('Failed to delete banner: ' + err.message, 'error');
  }
};

// ── Instagram Reels Manager ──
async function loadAdminReels() {
  const grid = $('#adminReelsGrid');
  const countBadge = $('#reelCountBadge');
  if (!grid) return;
  grid.innerHTML = '<p style="color:#aaa;font-size:1.3rem;padding:20px 0;">Loading reels from cloud...</p>';
  try {
    const data = await window.VFS_DB.getSettings('instagram_reels');
    const rawUrl = data && data.url ? data.url : '';
    const urls = rawUrl.split(/[\s,\n\r]+/).map(u => u.trim()).filter(u => u.length > 0);
    window._currentAdminReels = urls;
    if (countBadge) countBadge.textContent = urls.length;
    if (urls.length === 0) {
      grid.innerHTML = `
        <div style="grid-column:1/-1; padding:30px; text-align:center; background:rgba(255,255,255,0.02); border-radius:8px; border:1px dashed #444;">
          <p style="color:#888; font-size:1.3rem; margin:0 0 6px 0;">No Instagram reels currently showcased.</p>
          <small style="color:#666; font-size:1.1rem;">Paste an Instagram Reel URL above to feature it on the homepage!</small>
        </div>`;
      return;
    }
    grid.innerHTML = urls.map((url, idx) => {
      const match = url.match(/(?:\/reel\/|\/p\/|\/reels\/)([A-Za-z0-9_-]+)/);
      const shortcode = match ? match[1] : null;
      let embedHtml = '';
      if (shortcode) {
        embedHtml = `<iframe src="https://www.instagram.com/reel/${shortcode}/embed" style="width:100%; height:260px; border:none; border-radius:6px; overflow:hidden;" frameborder="0" scrolling="no"></iframe>`;
      } else {
        embedHtml = `<div style="height:120px; display:flex; align-items:center; justify-content:center; background:#1e2330; border-radius:6px; color:#aaa; font-size:1.2rem; padding:10px; text-align:center;">📹 Direct Video Link</div>`;
      }
      return `
        <div style="border:1px solid #333; border-radius:8px; padding:14px; background:#12151e; display:flex; flex-direction:column; gap:10px;">
          ${embedHtml}
          <div style="font-size:1.15rem; color:#aaa; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
            <a href="${safeHref(url)}" target="_blank" rel="noopener noreferrer" style="color:#e1306c; text-decoration:none;">${escapeHtml(url)} ↗</a>
          </div>
          <button onclick="deleteAdminReel(${idx})" style="background:#e74c3c; color:#fff; border:none; border-radius:4px; padding:8px 14px; font-size:1.2rem; font-weight:700; cursor:pointer; align-self:flex-end;">Delete Reel 🗑️</button>
        </div>`;
    }).join('');
  } catch (err) {
    console.error("Error loading reels:", err);
    grid.innerHTML = `<p style="color:#e74c3c; font-size:1.3rem;">Failed to load reels: ${escapeHtml(err.message)}</p>`;
  }
}
window.loadAdminReels = loadAdminReels;

window.addAdminReel = async function() {
  const input = $('#adminReelInput');
  if (!input) return;
  const newUrl = input.value.trim();
  if (!newUrl) {
    adminToast('Please enter an Instagram Reel URL', 'error');
    return;
  }
  const urls = window._currentAdminReels || [];
  if (urls.includes(newUrl)) {
    adminToast('This Reel is already added!', 'error');
    return;
  }
  urls.push(newUrl);
  adminToast('Adding Reel...', 'info');
  try {
    await window.VFS_DB.saveSettings('instagram_reels', { url: urls.join('\n'), updatedAt: Date.now() });
    adminToast('Reel added and published to homepage! 🎥');
    input.value = '';
    loadAdminReels();
  } catch (err) {
    adminToast('Failed to add reel: ' + err.message, 'error');
  }
};

window.deleteAdminReel = async function(index) {
  if (!confirm('Are you sure you want to remove this Instagram Reel from the homepage?')) return;
  const urls = window._currentAdminReels || [];
  if (index < 0 || index >= urls.length) return;
  urls.splice(index, 1);
  adminToast('Removing Reel...', 'info');
  try {
    await window.VFS_DB.saveSettings('instagram_reels', { url: urls.join('\n'), updatedAt: Date.now() });
    adminToast('Reel removed from storefront! 🗑️');
    loadAdminReels();
  } catch (err) {
    adminToast('Failed to remove reel: ' + err.message, 'error');
  }
};

// Setup Banner upload listener & tabs
document.addEventListener('DOMContentLoaded', () => {
  const bannerInput = $('#bannerFileInput');
  const bannerLinkInput = $('#bannerLinkInput');
  if (bannerInput) {
    bannerInput.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      adminToast('Uploading banner to Cloudinary CDN...');
      try {
        const url = await window.uploadToCloudinary(file);
        const link = bannerLinkInput ? bannerLinkInput.value.trim() : '';
        const banner = { id: 'banner_' + Date.now(), url, link: link || '#categories', createdAt: Date.now() };
        await window.VFS_DB.saveBanner(banner);
        adminToast('Banner uploaded successfully! 🖼️');
        if (bannerLinkInput) bannerLinkInput.value = '';
        loadBanners();
      } catch(err) {
        adminToast('Upload failed: ' + err.message, 'error');
      }
      bannerInput.value = '';
    });
  }

  // Hook all data-tab="banners" buttons
  document.querySelectorAll('[data-tab="banners"]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (typeof window.switchAdminTab === 'function') {
        window.switchAdminTab('banners');
      }
    });
  });
});

window.triggerResetDatabase = async function() {
  const confirmation = prompt("⚠️ DANGER: This will permanently DELETE orders, returns, reviews, wallets, wholesale users, birthdays, stock, and banners.\n\nType RESET VFS to confirm:");
  if (confirmation !== 'RESET VFS') {
    adminToast("Database reset cancelled.");
    return;
  }

  adminToast("Starting database reset... 🔄");

  try {
    // 1. Clear Firestore collections in safe 400-doc batches (Firestore limit is 500)
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      const collections = ['orders', 'returns', 'reviews', 'wallet_credits', 'wholesale_users', 'customer_birthdays', 'product_stock', 'banners'];
      for (const colName of collections) {
        const snap = await window.db.collection(colName).get();
        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const batch = window.db.batch();
          docs.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
          await batch.commit();
        }
      }
      adminToast("Cloud database collections cleared successfully.");
    }
  } catch (err) {
    console.error("Error clearing cloud database:", err);
    adminToast("Cloud database reset failed: " + err.message, "error");
  }

  // 2. Clear Local Storage keys
  const localKeys = [
    'vfs_orders',
    'vfs_wholesale_users',
    'vfs_wholesale_user',
    'vfs_wholesale_unlocked',
    'vfs_returns',
    'vfs_reviews',
    'vfs_customer_credits',
    'vfs_product_stock',
    'vfs_birthdays',
    'vfs_custom_products',
    'vfs_banners',
    'vfs_cart',
    'vfs_wl'
  ];
  localKeys.forEach(k => localStorage.removeItem(k));

  adminToast("Local cache reset complete! Reloading dashboard... 🌸");
}

// ── WHATSAPP NOTIFICATION LOGS MODULE ──
window._allWaLogsCache = [];

async function loadWhatsAppLogs() {
  const container = $('#waLogsListContainer');
  if (!container) return;

  container.innerHTML = `<div style="text-align:center; padding:40px; color:#8e8e93; font-size:1.3rem;">Loading WhatsApp activity logs...</div>`;

  try {
    let logs = [];

    if (window.VFS_CLOUD_ACTIVE && window.db) {
      const snap = await window.db.collection('whatsapp_logs').get();
      snap.forEach(doc => {
        const d = doc.data();
        logs.push({
          id: doc.id,
          timestamp: d.timestamp || 0,
          recipient: d.recipient || 'Customer',
          phone: d.phone || '',
          type: d.type || 'Notification',
          orderId: d.orderId || '',
          status: d.status || 'SENT',
          messageId: d.messageId || '',
          preview: d.preview || ''
        });
      });
      logs.sort((a, b) => b.timestamp - a.timestamp);
    } else {
      const listUrl = `https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/whatsapp_logs`;
      const res = await fetch(listUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const docs = data.documents || [];

      logs = docs.map(d => {
        const f = d.fields || {};
        return {
          id: d.name.split('/').pop(),
          timestamp: parseInt(f.timestamp?.integerValue || '0'),
          recipient: f.recipient?.stringValue || 'Customer',
          phone: f.phone?.stringValue || '',
          type: f.type?.stringValue || 'Notification',
          orderId: f.orderId?.stringValue || '',
          status: f.status?.stringValue || 'SENT',
          messageId: f.messageId?.stringValue || '',
          preview: f.preview?.stringValue || ''
        };
      }).sort((a, b) => b.timestamp - a.timestamp);
    }

    if (logs.length === 0) {
      container.innerHTML = `<div style="text-align:center; padding:40px; color:#8e8e93; font-size:1.3rem;">No WhatsApp logs recorded yet.</div>`;
      return;
    }

    window._allWaLogsCache = logs;
    filterAndRenderWaLogs();
  } catch (err) {
    console.error('Failed to load WhatsApp logs:', err);
    container.innerHTML = `<div style="text-align:center; padding:40px; color:#e74c3c; font-size:1.3rem;">Error loading WhatsApp logs: ${escapeHtml(err.message)}</div>`;
  }
}

function filterAndRenderWaLogs() {
  const search = ($('#waLogSearchInput')?.value || '').toLowerCase().trim();
  const filterType = $('#waLogFilterSelect')?.value || 'all';

  let filtered = window._allWaLogsCache || [];

  if (filterType !== 'all') {
    filtered = filtered.filter(l => l.type === filterType);
  }

  if (search) {
    filtered = filtered.filter(l => 
      l.phone.toLowerCase().includes(search) || 
      l.orderId.toLowerCase().includes(search) ||
      l.recipient.toLowerCase().includes(search)
    );
  }

  renderWhatsAppLogsList(filtered);
}

function renderWhatsAppLogsList(logs) {
  const container = $('#waLogsListContainer');
  if (!container) return;

  if (!logs || logs.length === 0) {
    container.innerHTML = `<div style="text-align:center; padding:40px; color:#8e8e93; font-size:1.3rem;">No matching WhatsApp logs found.</div>`;
    return;
  }

  const html = logs.map(log => {
    const dateStr = log.timestamp ? new Date(log.timestamp).toLocaleString('en-IN') : 'N/A';
    const statusColor = log.status === 'DELIVERED' ? '#27ae60' : log.status === 'READ' ? '#3498db' : '#f39c12';

    return `
      <div style="background:var(--color-surface-card); border:1px solid var(--color-border); border-radius:var(--rounded-md); padding:16px; display:flex; flex-direction:column; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div style="display:flex; align-items:center; gap:10px;">
            <span style="background:rgba(37,211,102,0.15); color:#25D366; font-weight:700; padding:3px 10px; border-radius:20px; font-size:1.15rem;">💬 ${log.type}</span>
            ${log.orderId ? `<span style="background:#2a2a2e; color:#D4AF37; font-weight:700; padding:3px 8px; border-radius:4px; font-size:1.1rem;">Order ${log.orderId}</span>` : ''}
          </div>
          <div style="display:flex; align-items:center; gap:10px; font-size:1.15rem;">
            <span style="color:${statusColor}; font-weight:700; text-transform:uppercase;">● ${log.status}</span>
            <span style="color:#8e8e93;">${dateStr}</span>
          </div>
        </div>
        
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-top:4px;">
          <div style="font-size:1.35rem; font-weight:700; color:#fff;">
            👤 ${log.recipient} <span style="color:#8e8e93; font-weight:400; font-size:1.2rem;">(+${log.phone})</span>
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <button onclick="openWaDirectChat('${log.phone}', '${log.recipient}')" style="background:#25D366; color:#fff; font-size:1.2rem; font-weight:700; border:none; padding:6px 14px; border-radius:6px; cursor:pointer; display:flex; align-items:center; gap:6px;">
              💬 Direct Chat
            </button>
            <a href="https://wa.me/${log.phone}" target="_blank" rel="noopener" style="color:#8e8e93; font-size:1.1rem; text-decoration:none; padding:4px 8px;">Web ↗</a>
          </div>
        </div>

        <div style="font-size:1.25rem; color:#ccc; background:#121214; padding:10px 12px; border-radius:6px; margin-top:4px; font-family:var(--font-body);">
          ${log.preview || 'WhatsApp notification delivered to customer.'}
        </div>

        ${log.messageId ? `<div style="font-size:1.05rem; color:#666; font-family:monospace;">Meta ID: ${log.messageId}</div>` : ''}
      </div>
    `;
  }).join('');

  container.innerHTML = html;
}

// ── DIRECT 2-WAY WHATSAPP CHAT MODAL LOGIC ──
window._activeChatPhone = '';
window._activeChatRecipient = '';

window.openWaDirectChat = function(phone, recipientName) {
  const modal = $('#waChatModal');
  const headerName = $('#waChatHeaderName');
  const headerPhone = $('#waChatHeaderPhone');
  const externalLink = $('#waChatExternalLink');
  const chatInput = $('#waChatInput');

  if (!modal) return;

  const cleanPhone = phone.toString().replace(/\D/g, '');
  window._activeChatPhone = cleanPhone;
  window._activeChatRecipient = recipientName || 'Customer';

  if (headerName) headerName.textContent = recipientName || 'Customer Chat';
  if (headerPhone) headerPhone.textContent = `+${cleanPhone}`;
  if (externalLink) externalLink.href = `https://wa.me/${cleanPhone}`;
  if (chatInput) chatInput.value = '';

  modal.style.display = 'flex';
  renderWaChatHistory();
};

function renderWaChatHistory() {
  const chatHistory = $('#waChatHistory');
  if (!chatHistory) return;

  const phone = window._activeChatPhone;
  if (!phone) return;

  const logs = (window._allWaLogsCache || []).filter(l => {
    const p = (l.phone || '').toString().replace(/\D/g, '');
    return p.includes(phone) || phone.includes(p);
  });

  if (logs.length === 0) {
    chatHistory.innerHTML = `<div style="text-align:center; color:#888; font-size:1.2rem; margin:auto;">No message history with this customer. Type below to start chat!</div>`;
    return;
  }

  const thread = [...logs].sort((a, b) => a.timestamp - b.timestamp);

  const html = thread.map(msg => {
    const isOutbound = msg.status === 'SENT' || msg.status === 'DELIVERED' || msg.status === 'READ';
    const timeStr = msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';

    return `
      <div style="display:flex; flex-direction:column; align-items: ${isOutbound ? 'flex-end' : 'flex-start'}; margin-bottom:6px;">
        <div style="max-width: 82%; background: ${isOutbound ? '#054c3b' : '#1e1e24'}; color: #fff; padding: 10px 14px; border-radius: 12px; font-size: 1.25rem; line-height: 1.4; white-space: pre-wrap; word-break: break-word; border:1px solid ${isOutbound ? '#0e624f' : '#2a2a2e'};">
          <div style="font-size:1.05rem; font-weight:700; color:${isOutbound ? '#25D366' : '#D4AF37'}; margin-bottom:4px;">${msg.type || 'Message'}</div>
          ${msg.preview || ''}
          <div style="font-size: 0.95rem; color: rgba(255,255,255,0.6); text-align: right; margin-top: 4px;">${timeStr} ${isOutbound ? '✓✓' : ''}</div>
        </div>
      </div>
    `;
  }).join('');

  chatHistory.innerHTML = html;
  chatHistory.scrollTop = chatHistory.scrollHeight;
}

// Event Listeners for WhatsApp Logs & Direct Chat
document.addEventListener('DOMContentLoaded', () => {
  const btnRefresh = $('#btnRefreshWaLogs');
  const searchInput = $('#waLogSearchInput');
  const filterSelect = $('#waLogFilterSelect');
  const btnSendChat = $('#btnSendWaChat');
  const closeChatModal = $('#closeWaChatModal');

  if (btnRefresh) btnRefresh.addEventListener('click', loadWhatsAppLogs);
  if (searchInput) searchInput.addEventListener('input', filterAndRenderWaLogs);
  if (filterSelect) filterSelect.addEventListener('change', filterAndRenderWaLogs);

  if (closeChatModal) {
    closeChatModal.addEventListener('click', () => {
      const modal = $('#waChatModal');
      if (modal) modal.style.display = 'none';
    });
  }

  if (btnSendChat) {
    btnSendChat.addEventListener('click', async () => {
      const input = $('#waChatInput');
      const msg = input ? input.value.trim() : '';
      if (!msg || !window._activeChatPhone) return;

      btnSendChat.disabled = true;
      btnSendChat.style.opacity = '0.6';

      try {
        const authHeaders = await getAdminAuthHeaders();
        const res = await fetch('/api/send-order-whatsapp?action=custom', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            phone: window._activeChatPhone,
            message: msg,
            recipientName: window._activeChatRecipient
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to send WhatsApp message');

        input.value = '';
        adminToast('WhatsApp message sent directly to customer! 🚀');

        await loadWhatsAppLogs();
        renderWaChatHistory();
      } catch (err) {
        alert('Error sending WhatsApp message: ' + err.message);
      } finally {
        btnSendChat.disabled = false;
        btnSendChat.style.opacity = '1';
      }
    });
  }

  const btnSyncCourier = $('#btnSyncCourier');
  if (btnSyncCourier) {
    btnSyncCourier.addEventListener('click', async () => {
      btnSyncCourier.disabled = true;
      btnSyncCourier.textContent = 'Syncing...';
      try {
        const authHeaders = await getAdminAuthHeaders();
        const res = await fetch('/api/sync-courier-status', { method: 'POST', headers: authHeaders });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to sync courier statuses');
        
        adminToast(`🚚 Courier Sync Complete! Scanned ${data.scannedCount || 0} orders, updated ${data.autoDeliveredOrders?.length || 0} as DELIVERED!`);
        await loadDashboard();
      } catch (err) {
        adminToast('Courier sync warning: ' + err.message, 'error');
      } finally {
        btnSyncCourier.disabled = false;
        btnSyncCourier.textContent = '🚚 Sync Deliveries';
      }
    });
  }
});


/* ===== ADMIN SLOT MANAGEMENT HANDLERS ===== */

function updateSlotToggleBadge(autoSave = true) {
  const toggle = document.getElementById('adminSlotToggle');
  const badge = document.getElementById('adminSlotStatusBadge');
  if (toggle && badge) {
    if (toggle.checked) {
      badge.textContent = 'ON (Slots Available)';
      badge.style.background = '#27ae60';
    } else {
      badge.textContent = 'OFF (Unavailable)';
      badge.style.background = '#e74c3c';
    }
    if (autoSave) {
      saveSlotSettings(true);
    }
  }
}

async function saveSlotSettings(silent = false) {
  const toggleEl = document.getElementById('adminSlotToggle');
  const meetInp = document.getElementById('adminMeetLinkInput');
  const enabled = toggleEl ? toggleEl.checked : false;
  const meetLink = meetInp ? meetInp.value.trim() : '';
  const todayStr = new Date().toISOString().split('T')[0];

  // 1. Client SDK Save
  try {
    if (window.db) {
      await window.db.collection('settings').doc('live_slot_settings').set({
        enabled: enabled,
        meetLink: meetLink,
        date: todayStr,
        fee: 500
      }, { merge: true });
    }
  } catch (err) {
    console.warn('Error saving slot settings via SDK:', err);
  }

  // 2. Direct REST API PATCH for 100% reliable save
  try {
    const url = 'https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/settings/live_slot_settings';
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          enabled: { booleanValue: enabled },
          meetLink: { stringValue: meetLink },
          date: { stringValue: todayStr },
          fee: { integerValue: 500 }
        }
      })
    });
  } catch (restErr) {
    console.warn('Error saving slot settings via REST:', restErr);
  }

  if (!silent) {
    const statusMsg = enabled ? '✅ Live Slot Turned ON! Customers can now book slots.' : '🔒 Live Slot Turned OFF! Booking is closed for today.';
    alert(statusMsg);
  }
}

async function loadSlotPanel() {
  updateSlotToggleBadge();
  const todayStr = new Date().toISOString().split('T')[0];

  try {
    if (window.db) {
      const doc = await window.db.collection('settings').doc('live_slot_settings').get();
      if (doc.exists) {
        const data = doc.data();
        const toggle = document.getElementById('adminSlotToggle');
        const meetInput = document.getElementById('adminMeetLinkInput');
        // Automatically reset to OFF if stored date is not today (passed midnight 12:00 AM)
        const isEnabledToday = (data.date === todayStr) && !!data.enabled;
        if (toggle) toggle.checked = isEnabledToday;
        if (meetInput) meetInput.value = data.meetLink || '';
        updateSlotToggleBadge();
      }

      // Real-time listener for today's slot bookings in Admin Panel (deduplicated by phone)
      if (window.adminSlotUnsub) window.adminSlotUnsub();
      window.adminSlotUnsub = window.db.collection('live_slot_bookings')
        .where('date', '==', todayStr)
        .onSnapshot(snap => {
          const tbody = document.getElementById('slotBookingsTbody');
          const countSpan = document.getElementById('slotCountSpan');

          // Deduplicate bookings by customer phone (last 10 digits)
          const uniqueMap = new Map();
          if (snap && snap.docs) {
            snap.docs.forEach(d => {
              const b = d.data();
              const cleanP = (b.phone || '').replace(/\D/g, '').slice(-10) || d.id;
              if (!uniqueMap.has(cleanP)) {
                uniqueMap.set(cleanP, b);
              } else {
                const existing = uniqueMap.get(cleanP);
                if ((b.bookedAt || 0) > (existing.bookedAt || 0)) {
                  uniqueMap.set(cleanP, b);
                }
              }
            });
          }
          const uniqueBookings = Array.from(uniqueMap.values());
          if (countSpan) countSpan.textContent = uniqueBookings.length;

          if (uniqueBookings.length === 0) {
            if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px; color:#888;">No slots booked yet today.</td></tr>';
            return;
          }

          let rowsHtml = '';
          const meetUrl = document.getElementById('adminMeetLinkInput') ? document.getElementById('adminMeetLinkInput').value.trim() : '';

          uniqueBookings.forEach((b, idx) => {
            const cleanPhone = (b.phone || '').replace(/[^0-9]/g, '');
            const waMsg = encodeURIComponent(`Hi ${b.name}! Here is your Google Meet link for today's 8:30 PM VFS Jewels Live Session: ${meetUrl || 'https://meet.google.com'}`);
            const waLink = `https://wa.me/${cleanPhone.length === 10 ? '91' + cleanPhone : cleanPhone}?text=${waMsg}`;

            rowsHtml += `
              <tr>
                <td>${idx + 1}</td>
                <td><strong>${b.name || 'Customer'}</strong></td>
                <td>${b.phone || '-'}</td>
                <td>${b.city || '-'}</td>
                <td><span style="background:rgba(39,174,96,0.2); color:#27ae60; padding:4px 8px; border-radius:4px; font-weight:700; font-size:0.9rem;">Paid ₹${b.slotFee || 500}</span><br><span style="font-size:0.75rem; color:#888;">${b.paymentId || 'PAY_SLOT_CONFIRMED'}</span></td>
                <td>
                  <a href="${waLink}" target="_blank" class="btn-primary" style="padding:6px 12px; font-size:0.9rem; text-decoration:none; background:#25D366; border-color:#25D366; display:inline-block;">
                    📱 Send WA Link
                  </a>
                </td>
              </tr>`;
          });

          if (tbody) tbody.innerHTML = rowsHtml;
        }, err => {
          console.warn('Real-time slot snapshot error:', err);
        });
    }
  } catch (err) {
    console.warn('Error loading slot panel:', err);
  }
}

// Hook into admin slots tab switcher
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-tab="slots"]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (typeof window.switchAdminTab === 'function') {
        window.switchAdminTab('slots');
      }
    });
  });
});




// ── Customer Wallet & Cloud Refund Management ──
window.loadAdminWallets = async function() {
  const tbody = document.getElementById('walletTableBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:30px; color:#aaa;">Fetching wallet accounts from Cloud...</td></tr>';
  
  try {
    const creditsMap = await window.VFS_DB.getWalletCredits();
    const users = await window.VFS_DB.getCustomers();

    const merged = {};
    if (creditsMap) {
      Object.keys(creditsMap).forEach(rawP => {
        const cleanP = rawP.replace(/\D/g, '').slice(-10);
        if (cleanP && cleanP.length === 10) merged[cleanP] = Math.max(merged[cleanP] || 0, Number(creditsMap[rawP]) || 0);
      });
    }

    if (users && Array.isArray(users)) {
      users.forEach(u => {
        const cleanP = (u.phone || u.id || '').replace(/\D/g, '').slice(-10);
        if (cleanP && cleanP.length === 10) {
          const bal = Number(u.walletBalance !== undefined ? u.walletBalance : (u.advancePaid || 0));
          if (bal > 0) {
            merged[cleanP] = Math.max(merged[cleanP] || 0, bal);
          }
        }
      });
    }

    const phones = Object.keys(merged);
    let grandTotal = 0;
    phones.forEach(p => grandTotal += merged[p]);

    const countEl = document.getElementById('adminKpiWalletCount');
    const totalEl = document.getElementById('adminKpiWalletTotal');
    if (countEl) countEl.textContent = phones.length;
    if (totalEl) totalEl.textContent = typeof fmt === 'function' ? fmt(grandTotal) : '₹' + grandTotal.toFixed(2);
    
    if (phones.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:30px; color:#aaa;">No wallet accounts found in Cloud.</td></tr>';
      return;
    }
    
    tbody.innerHTML = phones.map((phone, idx) => {
      const bal = merged[phone] || 0;
      return `
        <tr class="wallet-row" data-phone="${phone}">
          <td>${idx + 1}</td>
          <td><strong>+91 ${phone}</strong></td>
          <td><span style="font-weight:900; color:#27ae60; font-size:1.35rem;">₹${bal}</span></td>
          <td>Wholesale Advance & Store Credit</td>
          <td style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <button class="btn-card-primary" onclick="quickEditWalletPrompt('${phone}', ${bal})" style="padding:6px 12px; font-size:1.1rem; background:#2980b9; color:#fff; border:none; border-radius:4px; font-weight:700; cursor:pointer;">✏️ Edit Balance</button>
            <button class="btn-card-primary" onclick="quickCreditWalletPrompt('${phone}')" style="padding:6px 12px; font-size:1.1rem; background:#D4AF37; color:#121212; border:none; border-radius:4px; font-weight:700; cursor:pointer;">+ Add Credit</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch(e) {
    console.error("Error loading wallets:", e);
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:30px; color:#ff3b30;">Error loading wallets from Cloud.</td></tr>';
  }
};

window.filterAdminWalletTable = function() {
  const query = (document.getElementById('adminWalletSearchInput')?.value || '').trim().toLowerCase();
  const rows = document.querySelectorAll('#walletTableBody .wallet-row');
  rows.forEach(row => {
    const phone = row.dataset.phone || '';
    if (!query || phone.includes(query)) {
      row.style.display = '';
    } else {
      row.style.display = 'none';
    }
  });
};

window.quickCreditWalletPrompt = function(phone) {
  document.getElementById('adminWalletPhone').value = phone;
  const actionSel = document.getElementById('adminWalletActionType');
  if (actionSel) actionSel.value = 'add';
  document.getElementById('adminWalletAmount').focus();
};

window.quickEditWalletPrompt = async function(phone, currentBal) {
  const cleanP = String(phone).replace(/\D/g, '').slice(-10);
  const input = prompt(`✏️ Edit Wallet Balance for +91 ${cleanP}\n\nCurrent Balance: ₹${currentBal}\n\nEnter new exact wallet balance (₹):`, currentBal);
  if (input === null) return;
  const newBal = parseFloat(input);
  if (isNaN(newBal) || newBal < 0) {
    adminToast('Please enter a valid non-negative number!', 'error');
    return;
  }
  adminToast(`Updating wallet for +91 ${cleanP} to ₹${newBal}...`, 'info');
  try {
    await window.VFS_DB.saveWalletBalance(cleanP, newBal);
    adminToast(`✅ Wallet balance for +91 ${cleanP} updated to ₹${newBal}!`);
    await window.loadAdminWallets();
  } catch(err) {
    console.error("Error updating wallet:", err);
    adminToast('Failed to update wallet: ' + err.message, 'error');
  }
};

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('adminCreditWalletForm');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      let phone = document.getElementById('adminWalletPhone').value.trim().replace(/[^0-9]/g, '');
      if (phone.length === 12 && phone.startsWith('91')) phone = phone.slice(2);
      
      const actionType = document.getElementById('adminWalletActionType')?.value || 'set';
      const amt = parseFloat(document.getElementById('adminWalletAmount').value);
      const note = document.getElementById('adminWalletNote').value.trim() || 'Store Credit Adjustment';
      
      if (!phone || phone.length !== 10 || isNaN(amt) || amt < 0) {
        adminToast('Please enter a valid 10-digit phone number and amount!', 'error');
        return;
      }
      
      try {
        const currentBal = await window.VFS_DB.getCustomerWalletBalance(phone);
        const newBal = (actionType === 'set') ? amt : (currentBal + amt);
        await window.VFS_DB.saveWalletBalance(phone, newBal);
        
        adminToast(`✅ Wallet for +91 ${phone} ${actionType === 'set' ? 'set to' : 'credited to'} ₹${newBal}! 👛`);
        document.getElementById('adminWalletAmount').value = '';
        document.getElementById('adminWalletNote').value = '';
        await window.loadAdminWallets();
      } catch(err) {
        console.error("Error updating wallet:", err);
        adminToast("Failed to update wallet: " + err.message, "error");
      }
    });
  }
});



// Hook into admin wallets tab switcher
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-tab="wallets"]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (typeof window.switchAdminTab === 'function') {
        window.switchAdminTab('wallets');
      }
    });
  });
});


// ── 24/7 System Health & Error Monitor Panel ──
window.openSystemHealthModal = function() {
  const modal = $('#systemHealthModal');
  if (!modal) return;
  modal.style.display = 'flex';
  window.refreshSystemHealth();
};

window.refreshSystemHealth = async function() {
  const grid = $('#healthStatusGrid');
  const logsEl = $('#healthErrorLogs');
  if (!grid || !logsEl) return;

  grid.innerHTML = '<p style="color:#9ca3af;">Checking Firestore, Cloudinary, and environment config...</p>';
  logsEl.innerHTML = '<p style="color:#9ca3af;">Fetching recent error logs...</p>';

  try {
    const res = await fetch('/api/monitor');
    const data = await res.json();
    const badge = (ok, label) =>
      `<span style="display:inline-block;padding:3px 9px;border-radius:999px;font-weight:700;font-size:0.78rem;background:${ok ? '#064e3b' : '#7f1d1d'};color:${ok ? '#6ee7b7' : '#fca5a5'};">${ok ? '● OK' : '● MISSING/DOWN'} ${escapeHtml(label)}</span>`;

    const envItems = Object.entries(data.env || {}).map(([k, v]) => badge(v, k)).join(' ');
    grid.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px;">
        <div style="background:#1f2937;padding:12px;border-radius:8px;border:1px solid ${data.checks?.firestore?.ok ? '#10b981' : '#ef4444'};">
          <div style="color:#9ca3af;font-size:0.78rem;">Firestore</div>
          <div style="font-weight:800;font-size:1.05rem;">${data.checks?.firestore?.ok ? 'Online' : 'Degraded'} (${escapeHtml(data.checks?.firestore?.latencyMs || 0)}ms)</div>
        </div>
        <div style="background:#1f2937;padding:12px;border-radius:8px;border:1px solid ${data.checks?.cloudinary?.ok ? '#10b981' : '#ef4444'};">
          <div style="color:#9ca3af;font-size:0.78rem;">Cloudinary CDN</div>
          <div style="font-weight:800;font-size:1.05rem;">${data.checks?.cloudinary?.ok ? 'Online' : 'Degraded'} (${escapeHtml(data.checks?.cloudinary?.latencyMs || 0)}ms)</div>
        </div>
        <div style="background:#1f2937;padding:12px;border-radius:8px;border:1px solid #374151;">
          <div style="color:#9ca3af;font-size:0.78rem;">Checkout Mode</div>
          <div style="font-weight:800;font-size:1.05rem;">${data.paymentsPaused ? 'Paused (Maintenance)' : 'Live Accepting Orders'}</div>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">${envItems}</div>
      <div style="color:#6b7280;font-size:0.75rem;margin-top:8px;">Last checked: ${escapeHtml(data.istTime || '')}</div>
    `;
  } catch (err) {
    grid.innerHTML = `<p style="color:#f87171;">Failed to fetch health check: ${escapeHtml(err.message)}</p>`;
  }

  try {
    const headers = await getAdminAuthHeaders();
    const res = await fetch('/api/monitor?action=errors', { headers });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load logs');
    if (!data.errors || data.errors.length === 0) {
      logsEl.innerHTML = '<div style="padding:14px;background:#064e3b;color:#6ee7b7;border-radius:8px;">✅ Zero errors captured in Firestore error_logs.</div>';
      return;
    }
    logsEl.innerHTML = data.errors.map(e => `
      <div style="background:#1f2937;border:1px solid #374151;border-left:3px solid #ef4444;border-radius:6px;padding:10px;margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <strong style="color:#fca5a5;">${escapeHtml(e.type || 'error')}: ${escapeHtml(e.message || '')}</strong>
          <span style="color:#9ca3af;font-size:0.75rem;">${escapeHtml(e.istTime || '')}</span>
        </div>
        <div style="color:#9ca3af;font-size:0.78rem;margin-top:4px;">Page: ${escapeHtml(e.page || '')} | Where: ${escapeHtml(e.source || '')}${e.lineno ? ':' + escapeHtml(e.lineno) : ''}</div>
        ${e.stack ? `<pre style="background:#0f172a;color:#cbd5e1;padding:6px;border-radius:4px;overflow:auto;font-size:0.72rem;margin:6px 0 0;">${escapeHtml(String(e.stack).slice(0, 400))}</pre>` : ''}
      </div>
    `).join('');
  } catch (err) {
    logsEl.innerHTML = `<p style="color:#f87171;">Error logs unavailable: ${escapeHtml(err.message)}</p>`;
  }
};

window.sendTestMonitorAlert = async function() {
  try {
    const headers = await getAdminAuthHeaders();
    const res = await fetch('/api/monitor?action=test', { method: 'POST', headers });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    if (data.telegramConfigured) {
      adminToast('Test alert sent to Telegram! 📨');
    } else {
      adminToast('Set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in Vercel to enable Telegram alerts.', 'error');
    }
  } catch (err) {
    adminToast('Test alert error: ' + err.message, 'error');
  }
};
