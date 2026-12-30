

/* =========================================================
   VFS Jewellery — App Logic
   ========================================================= */

// ── Product Data ──
const PRODUCTS = [];

// PRODUCTS catalog loaded dynamically from vfs-products.json

// ── Cloud Persistence & File Upload wrappers ──
window.VFS_CLOUD_ACTIVE = false;
window.VFS_CONFIG = {
  firebase: null,
  cloudinary: null,
  storeStatus: {
    paymentsPaused: true
  }
};
window.VFS_PRODUCTS_CACHE = [];

window.isPaymentsPaused = function() {
  if (window.VFS_CONFIG && window.VFS_CONFIG.storeStatus && typeof window.VFS_CONFIG.storeStatus.paymentsPaused === 'boolean') {
    return window.VFS_CONFIG.storeStatus.paymentsPaused;
  }
  return true;
};

window.getPaymentPauseNotice = function() {
  return window.VFS_CONFIG?.storeStatus?.pauseNotice || "We are temporarily pausing checkout & online payments for maintenance and inventory updates. You can still browse our wholesale collections. We will resume accepting orders shortly!";
};

window.updateStorePauseUI = function() {
  const isPaused = window.isPaymentsPaused();
  const banner = document.getElementById('storePauseBanner');
  if (banner) {
    banner.style.display = isPaused ? 'flex' : 'none';
  }
  const cartNotice = document.getElementById('cartPauseNoticeBox');
  if (cartNotice) {
    cartNotice.style.display = isPaused ? 'block' : 'none';
  }
  const checkoutBtn = document.getElementById('checkoutBtn');
  if (checkoutBtn) {
    if (isPaused) {
      checkoutBtn.style.opacity = '0.65';
      checkoutBtn.style.cursor = 'not-allowed';
      checkoutBtn.innerHTML = '<span>Orders Temporarily Paused ⏸️</span>';
    } else {
      checkoutBtn.style.opacity = '';
      checkoutBtn.style.cursor = '';
      if (checkoutBtn.innerHTML.includes('Orders Temporarily Paused')) {
        checkoutBtn.innerHTML = 'Proceed to Checkout';
      }
    }
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', window.updateStorePauseUI);
} else {
  window.updateStorePauseUI();
}
async function initCloudConfig() {
  try {
    const res = await fetch('vfs-config.json');
    if (res.ok) {
      const config = await res.json();
      window.VFS_CONFIG = config;
      if (typeof window.updateStorePauseUI === 'function') {
        window.updateStorePauseUI();
      }
      if (config.firebase && config.firebase.apiKey && !config.firebase.apiKey.startsWith("YOUR_")) {
        if (!firebase.apps || !firebase.apps.length) {
          firebase.initializeApp(config.firebase);
        }
        window.db = firebase.firestore();
        window.VFS_CLOUD_ACTIVE = true;
        console.log("🔥 VFS Cloud: Connected to Firebase Firestore.");
        
        // Sync catalog from Firestore by merging with catalog
        const dbProducts = await window.VFS_DB.getProducts();
        if (dbProducts && dbProducts.length > 0) {
          const map = new Map();
          (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0 ? window.VFS_PRODUCTS_CACHE : PRODUCTS).forEach(p => map.set(String(p.id), p));
          dbProducts.forEach(p => {
            const idKey = String(p.id || p.sku || '');
            if (idKey) {
              const existing = map.get(idKey) || {};
              map.set(idKey, { ...existing, ...p, id: existing.id !== undefined ? existing.id : p.id });
            }
          });
          window.VFS_PRODUCTS_CACHE = Array.from(map.values()).filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo');
          PRODUCTS.length = 0;
          PRODUCTS.push(...window.VFS_PRODUCTS_CACHE);
          PRODUCTS.forEach(p => {
            const s = (p.stock !== undefined && p.stock !== null) ? Number(p.stock) : 0;
            window.VFS_STOCK_CACHE[p.id] = s;
            window.VFS_STOCK_CACHE[String(p.id)] = s;
          });
          try {
            localStorage.setItem('vfs_custom_products', JSON.stringify(window.VFS_PRODUCTS_CACHE));
          } catch(e) {}
          if (typeof renderProducts === 'function') renderProducts(null);
          if (typeof renderProductShelves === 'function') renderProductShelves();
        }

        // Setup Real-time Firestore Listeners for Products and Stock
        setupRealtimeProductsListener();
        setupRealtimeCategoriesListener();

        // Immediately sync hero banners from cloud
        if (typeof window.loadDynamicHeroBanners === 'function') {
          window.loadDynamicHeroBanners();
        }
      }
    }
  } catch (e) {
    console.warn("⚠️ VFS Cloud: Falling back to localStorage mode.", e);
  }
}

window._vfsCategoriesListenerActive = false;
function setupRealtimeCategoriesListener() {
  if (!window.db || window._vfsCategoriesListenerActive) return;
  window._vfsCategoriesListenerActive = true;
  try {
    window.db.collection('settings').doc('categories').onSnapshot(doc => {
      if (doc && doc.exists) {
        const data = doc.data() || {};
        let list = Array.isArray(data.list) ? data.list : [];
        let deleted = Array.isArray(data.deleted) ? data.deleted : [];
        const delSet = new Set(deleted.map(d => String(d).trim().toLowerCase()));
        list = list.filter(c => !delSet.has(String(c).trim().toLowerCase()));
        
        window._vfsCloudCategories = list;
        window._vfsDeletedCategories = deleted;
        try {
          localStorage.setItem('vfs_custom_categories', JSON.stringify(list));
          localStorage.setItem('vfs_deleted_categories', JSON.stringify(deleted));
        } catch(e) {}
        if (typeof window.renderDynamicHeaderCategories === 'function') {
          window.renderDynamicHeaderCategories();
        }
        if (typeof populateDrawerCategories === 'function') {
          populateDrawerCategories();
        }
      }
    }, err => {
      console.warn("Firestore categories listener note:", err);
    });
  } catch(e) {
    console.warn("Error setting up categories listener:", e);
  }
}

window._vfsProductsListenerActive = false;
function setupRealtimeProductsListener() {
  if (!window.db || window._vfsProductsListenerActive) return;
  window._vfsProductsListenerActive = true;
  try {
    window.db.collection('products').onSnapshot(snapshot => {
      if (!snapshot) return;
      let hasChanges = false;
      const prodMap = new Map();
      (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0 ? window.VFS_PRODUCTS_CACHE : PRODUCTS).forEach(p => prodMap.set(String(p.id), p));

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
          // 'added' or 'modified'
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
        window.VFS_PRODUCTS_CACHE = Array.from(prodMap.values()).filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo');
        PRODUCTS.length = 0;
        PRODUCTS.push(...window.VFS_PRODUCTS_CACHE);
        try {
          localStorage.setItem('vfs_custom_products', JSON.stringify(window.VFS_PRODUCTS_CACHE));
        } catch(e) {}

        console.log("🔥 Real-time sync: Catalog updated from Firestore.");
        if (typeof renderProducts === 'function') renderProducts(typeof currentFilter !== 'undefined' ? currentFilter : null);
        if (typeof renderProductShelves === 'function') renderProductShelves();
        if (typeof renderWishlist === 'function') renderWishlist();
        if (typeof updateCounts === 'function') updateCounts();
        if (typeof window.renderDynamicHeaderCategories === 'function') window.renderDynamicHeaderCategories();
        if (typeof populateDrawerCategories === 'function') populateDrawerCategories();

        // If PDP is open for this modified product, refresh PDP
        if (window.currentPdpProductId) {
          const curIdStr = String(window.currentPdpProductId);
          const modal = document.getElementById('productModal') || document.getElementById('pdpOverlay');
          if (modal && (modal.classList.contains('active') || modal.style.display !== 'none')) {
            const updatedP = window.VFS_PRODUCTS_CACHE.find(p => String(p.id) === curIdStr);
            if (updatedP && typeof openPDP === 'function') {
              openPDP(updatedP.id);
            }
          }
        }
      }
    }, err => {
      console.warn("Firestore products snapshot listener note:", err);
    });

    // Real-time stock updates (always updates cache, products, wishlist, category page & open PDP!)
    window.db.collection('product_stock').onSnapshot(snapshot => {
      if (!snapshot) return;
      let stockChanged = false;
      snapshot.docChanges().forEach(change => {
        const data = change.doc.data();
        if (!data || data.stock === undefined) return;
        const pId = String(change.doc.id);
        const newStock = Number(data.stock);
        if (!isNaN(newStock)) {
          const numId = !isNaN(Number(pId)) ? Number(pId) : pId;
          const prevVal = window.VFS_STOCK_CACHE[pId];
          if (prevVal !== newStock) stockChanged = true;
          window.VFS_STOCK_CACHE[pId] = newStock;
          window.VFS_STOCK_CACHE[numId] = newStock;
          const p = (window.VFS_PRODUCTS_CACHE || PRODUCTS).find(x => String(x.id) === pId);
          if (p && p.stock !== newStock) {
            p.stock = newStock;
            stockChanged = true;
          }
        }
      });
      if (stockChanged) {
        if (typeof renderProducts === 'function') renderProducts(typeof currentFilter !== 'undefined' ? currentFilter : null);
        if (typeof renderProductShelves === 'function') renderProductShelves();
        if (typeof renderWishlist === 'function') renderWishlist();
        const catView = document.getElementById('categoryPageView');
        if (catView && catView.style.display !== 'none' && typeof window.location.hash === 'string' && window.location.hash.startsWith('#category=') && typeof openCategoryPage === 'function') {
          openCategoryPage(window.location.hash.replace('#category=', ''));
        }
        if (window.currentPdpProductId) {
          const modal = document.getElementById('productModal') || document.getElementById('pdpOverlay');
          if (modal && (modal.classList.contains('active') || modal.style.display !== 'none') && typeof openPDP === 'function') {
            openPDP(window.currentPdpProductId);
          }
        }
      }
    }, err => {
      console.warn("Firestore stock snapshot listener note:", err);
    });
  } catch(e) {
    console.warn("Error attaching realtime products listener:", e);
  }
}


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

function getStockForProduct(p) {
  if (!p) return 0;
  const id = p.id;
  const cachedS = (window.VFS_STOCK_CACHE && window.VFS_STOCK_CACHE[id] !== undefined)
    ? window.VFS_STOCK_CACHE[id]
    : (window.VFS_STOCK_CACHE && window.VFS_STOCK_CACHE[String(id)] !== undefined ? window.VFS_STOCK_CACHE[String(id)] : undefined);
  if (cachedS !== undefined && cachedS !== null) return Number(cachedS);
  if (p.stock !== undefined && p.stock !== null) return Number(p.stock);
  return 0;
}

window.VFS_DB = {
  // ── Orders ──
  getOrders: async function() {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const snap = await window.db.collection('orders').get();
        const ordersMap = new Map();
        snap.forEach(doc => {
          const data = doc.data() || {};
          const rawId = data.id || doc.id;
          const cleanId = String(rawId).replace('#', '').trim().toUpperCase();
          if (cleanId && !ordersMap.has(cleanId)) {
            ordersMap.set(cleanId, { ...data, id: '#' + cleanId });
          }
        });
        return Array.from(ordersMap.values());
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
        // ALWAYS use cleanId as the Firestore document ID to match backend REST APIs
        await window.db.collection('orders').doc(cleanId).set(normalizedOrder);
        // Also remove legacy hash document if it existed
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
    const cleanId = String(orderId || '').replace('#', '').trim();
    const hashId = '#' + cleanId;
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('orders').doc(cleanId).set(updates, { merge: true });
        window.db.collection('orders').doc(hashId).delete().catch(() => {});
        return;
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

  getCustomerWalletBalance: async function(phone) {
    const cleanPhone = (phone || '').toString().replace(/\D/g, '').slice(-10);
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const doc = await window.db.collection('wallet_credits').doc(cleanPhone).get();
        if (doc.exists) {
          return doc.data().balance || 0;
        }
        const userDoc = await window.db.collection('wholesale_users').doc(cleanPhone).get();
        if (userDoc.exists && userDoc.data().walletBalance !== undefined) {
          return userDoc.data().walletBalance || 0;
        }
        return 0;
      } catch(e) {
        console.error("Firestore read error:", e);
      }
    }
    const local = localStorage.getItem('vfs_customer_credits');
    let credits = local ? JSON.parse(local) : {};
    return credits[cleanPhone] || credits[phone] || 0;
  },

  saveWalletBalance: async function(phone, balance) {
    const cleanPhone = (phone || '').toString().replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length !== 10) return;
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('wallet_credits').doc(cleanPhone).set({ phone: cleanPhone, balance: balance, updatedAt: Date.now() }, { merge: true });
        await window.db.collection('wholesale_users').doc(cleanPhone).set({ walletBalance: balance }, { merge: true });
        await window.db.collection('wholesale_users').doc('phone_' + cleanPhone).set({ walletBalance: balance }, { merge: true });
        await window.db.collection('wholesale_users').doc('91' + cleanPhone).set({ walletBalance: balance }, { merge: true });
        return;
      } catch(e) {
        console.error("Firestore write error:", e);
      }
    }
    const local = localStorage.getItem('vfs_customer_credits');
    let credits = local ? JSON.parse(local) : {};
    credits[cleanPhone] = balance;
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
      } catch(e) {
        console.error("Firestore write product error:", e);
      }
    }
    try {
      const local = localStorage.getItem('vfs_custom_products');
      let list = local ? JSON.parse(local) : [];
      const idx = list.findIndex(p => String(p.id) === idStr);
      if (idx !== -1) {
        list[idx] = { ...list[idx], ...cleanProduct };
      } else {
        list.push(cleanProduct);
      }
      localStorage.setItem('vfs_custom_products', JSON.stringify(list));
      localStorage.setItem('vfs_products', JSON.stringify(list));
    } catch(e) {}
  },

  // ── Product Stock ──
  getProductStock: async function(productId) {
    const idStr = String(productId);
    const cached = window.VFS_STOCK_CACHE[idStr] !== undefined ? window.VFS_STOCK_CACHE[idStr] : window.VFS_STOCK_CACHE[productId];
    if (cached !== undefined && cached !== null) return Number(cached);
    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        const doc = await window.db.collection('product_stock').doc(idStr).get();
        if (doc.exists && doc.data().stock !== undefined) return Number(doc.data().stock);
      } catch(e) {}
    }
    const p = getFullCatalog().find(x => String(x.id) === idStr);
    return (p && p.stock !== undefined && p.stock !== null) ? Number(p.stock) : 0;
  },

  saveProductStock: async function(productId, stock) {
    const idStr = String(productId);
    const numStock = Number(stock);
    
    // Manage out-of-stock timestamp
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
      try {
        await window.db.collection('product_stock').doc(idStr).set({ stock: numStock, outOfStockSince: oosTimestamp }, { merge: true });
        return;
      } catch(e) {
        console.error("Firestore write stock error:", e);
      }
    }
    const local = localStorage.getItem('vfs_product_stock');
    const stockMap = local ? JSON.parse(local) : {};
    stockMap[idStr] = numStock;
    localStorage.setItem('vfs_product_stock', JSON.stringify(stockMap));
  },

  // ── Birthday ──
  getBirthday: async function(phone) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        const doc = await window.db.collection('customer_birthdays').doc(phone).get();
        if (doc.exists) return doc.data();
        return null;
      } catch(e) {
        console.error("Firestore read birthday error:", e);
      }
    }
    const local = localStorage.getItem('vfs_birthdays');
    const map = local ? JSON.parse(local) : {};
    return map[phone] || null;
  },

  saveBirthday: async function(phone, data) {
    if (window.VFS_CLOUD_ACTIVE) {
      try {
        await window.db.collection('customer_birthdays').doc(phone).set(data);
        return;
      } catch(e) {
        console.error("Firestore write birthday error:", e);
      }
    }
    const local = localStorage.getItem('vfs_birthdays');
    const map = local ? JSON.parse(local) : {};
    map[phone] = data;
    localStorage.setItem('vfs_birthdays', JSON.stringify(map));
  },

  // ── Banners ──
  getBanners: async function() {
    // 1. Direct Firestore REST API (fastest on initial load, works without waiting for Firebase SDK)
    try {
      const res = await fetch('https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/banners');
      if (res.ok) {
        const data = await res.json();
        if (data.documents && data.documents.length > 0) {
          const banners = data.documents.map(d => {
            const f = d.fields || {};
            return {
              id: f.id?.stringValue || d.name.split('/').pop(),
              url: f.url?.stringValue || '',
              link: f.link?.stringValue || '#categories',
              createdAt: Number(f.createdAt?.integerValue || 0)
            };
          }).filter(b => b.url);
          banners.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
          if (banners.length > 0) return banners;
        }
      }
    } catch(err) {
      console.warn("Direct REST banners fetch note:", err);
    }

    // 2. Try Firestore SDK if active
    if (window.db) {
      try {
        const snap = await window.db.collection('banners').get();
        const banners = [];
        snap.forEach(doc => banners.push({ id: doc.id, ...doc.data() }));
        if (banners.length > 0) {
          banners.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
          return banners;
        }
      } catch(e) {
        console.warn("Firestore SDK read banners notice:", e);
      }
    }

    // 3. Local fallback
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
    const list = local ? JSON.parse(local) : [];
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
    const local = localStorage.getItem('vfs_wholesale_customers');
    return local ? JSON.parse(local) : [];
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


function getFullCatalog() {
  const list = (window.VFS_PRODUCTS_CACHE && window.VFS_PRODUCTS_CACHE.length > 0)
    ? window.VFS_PRODUCTS_CACHE
    : PRODUCTS;
  return list.filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo');
}

// ── DYNAMIC CATEGORIES MANAGEMENT ──
window.BASE_CATEGORIES = ['kadas', 'chains', 'bracelets', 'earrings', 'necklaces'];
window._vfsCloudCategories = [];
window._vfsDeletedCategories = [];

function getAllCategories() {
  const catSet = new Set();
  
  // Excluded system & invalid category keys (demo is permanently blocked)
  const excluded = new Set(['all', 'bestsellers', 'offer_stock', 'sale', 'uncategorized', 'none', '', 'null', 'undefined', 'demo']);
  
  // Deleted categories blacklist
  let deletedCats = [];
  try {
    const delStored = localStorage.getItem('vfs_deleted_categories');
    if (delStored) deletedCats = JSON.parse(delStored);
  } catch(e) {}
  if (Array.isArray(window._vfsDeletedCategories)) {
    window._vfsDeletedCategories.forEach(d => { if (d) deletedCats.push(d); });
  }
  deletedCats.forEach(d => {
    if (d) excluded.add(String(d).trim().toLowerCase());
  });
  
  // 1. Standard base categories in fixed order
  window.BASE_CATEGORIES.forEach(c => {
    const clean = c.toLowerCase();
    if (!excluded.has(clean)) catSet.add(clean);
  });
  
  // 2. Custom categories from local storage cache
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
  if (Array.isArray(window._vfsCloudCategories)) {
    window._vfsCloudCategories.forEach(c => {
      if (c) {
        const clean = String(c).trim().toLowerCase();
        if (clean && !excluded.has(clean)) catSet.add(clean);
      }
    });
  }
  
  // 4. Any categories from products currently in catalog
  const catalog = typeof getFullCatalog === 'function' ? getFullCatalog() : (window.VFS_PRODUCTS_CACHE || []);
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
  
  // Always append offer_stock at the end
  list.push('offer_stock');
  
  return list;
}

function formatCategoryLabel(cat) {
  const specialNames = {
    'kadas': 'Kadas Collection',
    'chains': 'Chains Collection',
    'bracelets': 'Bracelets Collection',
    'earrings': 'Earrings Collection',
    'earrings': 'Earrings Collection',
    'necklaces': 'Necklaces Collection',
    'offer_stock': 'Offer Stock (Special)',
    'bestsellers': 'Bestsellers'
  };
  
  const key = String(cat || '').trim().toLowerCase();
  if (specialNames[key]) return specialNames[key];
  
  const words = key.replace(/[-_]/g, ' ').split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  if (/collection$/i.test(words)) {
    return words;
  }
  return words + ' Collection';
}

window.renderDynamicHeaderCategories = function() {
  const menu = document.getElementById('headerCategoriesMenu');
  if (!menu) return;
  
  const categories = getAllCategories();
  
  menu.innerHTML = `
    <div class="mega-heading">Shop Categories</div>
    ${categories.map(cat => `
      <a href="#category=${cat}" data-filter="${cat}">${formatCategoryLabel(cat)}</a>
    `).join('')}
  `;
  
  // Wire dynamic click listeners
  menu.querySelectorAll('a[data-filter]').forEach(a => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const filter = a.dataset.filter;
      if (filter === 'all') {
        window.location.hash = '';
        setTimeout(() => {
          document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
        }, 50);
      } else {
        window.location.hash = '#category=' + filter;
      }
    });
  });
};

const CATEGORY_BANNERS = {
  bracelets: { 
    title: "Bracelets Collection", 
    desc: "Elegant handcrafted anti-tarnish gold & CZ bracelets.", 
    img: "assets/cat_preview_bracelets.png" 
  },
  necklaces: { 
    title: "Necklaces Collection", 
    desc: "Exquisite handcrafted gold & CZ necklace sets.", 
    img: "assets/cat_preview_necklaces.png" 
  },
  kadas: { 
    title: "Kadas Collection", 
    desc: "Premium handcrafted daily-wear gold plated Kadas.", 
    img: "assets/cat_preview_kadas.png" 
  },
  chains: { 
    title: "Chains Collection", 
    desc: "Classic and luxury gold-plated chains and necklaces.", 
    img: "assets/cat_preview_chains.png" 
  },
  earrings: { 
    title: "Earrings Collection", 
    desc: "Dazzling handcrafted earrings for every occasion.", 
    img: "assets/cat_preview_earrings.png?v=20260807_v1" 
  },
  rings: {
    title: "Rings Collection",
    desc: "Stunning anti-tarnish gold & CZ designer rings.",
    img: ""
  }
};

const TESTIMONIALS = [
  { name: 'Priya M.', text: 'The quality is amazing for this price! My friends thought it was real gold. The anti-tarnish coating really works — been wearing it daily for 3 months.', rating: 5 },
  { name: 'Karthik N.', text: 'Good quality Kada, anti-tarnish coating is solid. Delivery took 4 days to Bangalore instead of 2, but the product is genuine.', rating: 4 },
  { name: 'Ananya S.', text: 'Ordered the pendant set as a gift for my mom. The packaging was so premium, she was thrilled! The CZ stones genuinely sparkle.', rating: 5 },
  { name: 'Pooja Sharma', text: 'Ring design is very pretty and stones are bright. Sizing was slightly snug on my finger so needed exchange, but support team resolved it quickly.', rating: 3 },
  { name: 'Riya K.', text: 'Best imitation jewellery brand I\'ve found. No skin irritation, gorgeous designs, and delivery was super fast. Already ordered my 4th piece!', rating: 5 },
  { name: 'Vikram Raj', text: 'Wholesale price and gold finish are top notch. Outer box packaging was slightly pressed during transit, but jewellery inside was in perfect condition.', rating: 4 },
  { name: 'Sneha P.', text: 'The halo ring looks exactly like the ones I saw at Tanishq but at a fraction of the cost. VFS has earned a loyal customer.', rating: 4 },
  { name: 'Sanjana Reddy', text: 'Heavy chain feels premium. Slightly darker shade than expected under low room light, but looks super rich in daylight!', rating: 4 },
  { name: 'Kavya D.', text: 'I was skeptical about online jewellery but VFS exceeded expectations. The gold plating is thick and the weight feels premium.', rating: 5 },
  { name: 'Meera R.', text: 'Bought couple rings for our anniversary. Perfect fit, beautiful finish, and the gift box made it extra special. Highly recommend!', rating: 5 }
];

// ── State ──
window.VFS_STOCK_CACHE = {};
let cart = [];
try {
  const storedCart = localStorage.getItem('vfs_cart');
  cart = storedCart ? JSON.parse(storedCart) : [];
  if (!Array.isArray(cart)) cart = [];
  
  // 24-Hour Cart Expiration: Remove items added more than 24 hours ago
  const now = Date.now();
  let expired = false;
  cart = cart.map(item => {
    if (!item.addedAt) item.addedAt = now;
    return item;
  }).filter(item => {
    if (now - item.addedAt > 24 * 60 * 60 * 1000) {
      expired = true;
      return false;
    }
    return true;
  });
  if (expired) {
    localStorage.setItem('vfs_cart', JSON.stringify(cart));
  }
} catch (e) {
  cart = [];
}

let wishlist = [];
try {
  const storedWl = localStorage.getItem('vfs_wl');
  wishlist = storedWl ? JSON.parse(storedWl) : [];
  if (!Array.isArray(wishlist)) wishlist = [];
} catch (e) {
  wishlist = [];
}

// ── Helpers ──
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const fmt = (n) => '₹' + n.toLocaleString('en-IN');
const pct = (price, mrp) => Math.round(((mrp - price) / mrp) * 100);
const stars = (r) => '★'.repeat(Math.floor(r)) + (r % 1 >= 0.5 ? '½' : '');
const clOpt = (url, width = 380) => {
  if (!url || typeof url !== 'string' || url.trim() === '') {
    return 'https://res.cloudinary.com/cwx4zame/image/upload/f_auto,q_auto,w_380/v1783178917/whbmflasdurxiag7au7t.jpg';
  }
  if (!url.includes('cloudinary.com')) return url;
  
  const parts = url.split('/upload/');
  if (parts.length === 2) {
    let cleanPath = parts[1];
    const pathSegments = cleanPath.split('/');
    if (pathSegments.length > 1 && (pathSegments[0].includes('_') || pathSegments[0].includes('w_') || pathSegments[0].includes('q_'))) {
      pathSegments.shift();
      cleanPath = pathSegments.join('/');
    }
    return `${parts[0]}/upload/f_auto,q_auto,w_${width}/${cleanPath}`;
  }
  return url;
};
window.clOpt = clOpt;

// ── Shopping Mode State (Retail/Wholesale) ──
let shoppingMode = 'wholesale';
localStorage.setItem('vfs_user_mode', 'wholesale');
localStorage.setItem('vfs_shopping_mode', 'wholesale');
document.documentElement.setAttribute('data-shopping-mode', 'wholesale');
let wholesaleUser = null;
let tempPhone = '';
try {
  const storedUser = localStorage.getItem('vfs_wholesale_user');
  wholesaleUser = storedUser ? JSON.parse(storedUser) : null;
} catch (e) {
  wholesaleUser = null;
}
let wholesaleUnlocked = localStorage.getItem('vfs_wholesale_unlocked') === 'true' || !!wholesaleUser;

async function checkWholesaleStatus() {
  if (!wholesaleUser) return;
  if (window.VFS_CLOUD_ACTIVE && window.db) {
    try {
      const uid = wholesaleUser.uid || ('phone-' + wholesaleUser.phone);
      const doc = await window.db.collection('wholesale_users').doc(uid).get();
      if (doc.exists) {
        const data = doc.data();
        wholesaleUser = data;
        wholesaleUnlocked = data.unlocked === true;
        saveState();
        // updateModeUI is only available inside setupShoppingMode scope;
        // use VFS_UPDATE_LOCK_UI which is exposed globally once setup runs
        if (window.VFS_UPDATE_LOCK_UI) window.VFS_UPDATE_LOCK_UI();
      }
    } catch (e) {
      console.warn("Error syncing wholesale status:", e);
    }
  }
}

// Expose so initApp can await it after Firestore is ready
window.VFS_CHECK_WHOLESALE_STATUS = checkWholesaleStatus;

// Google redirect authentication handler on page load
function handleGoogleRedirectResult() {
  if (!window.firebase) return;
  firebase.auth().getRedirectResult().then(async (result) => {
    if (result && result.user) {
      const user = result.user;
      toast("Google Authentication successful! 🌸");
      
      let userData = null;
      if (window.VFS_CLOUD_ACTIVE && window.db) {
        const doc = await window.db.collection('wholesale_users').doc(user.uid).get();
        if (doc.exists) {
          userData = doc.data();
        }
      } else {
        const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
        if (mockUsers[user.uid]) userData = mockUsers[user.uid];
      }
      
      if (userData) {
        wholesaleUser = userData;
        shoppingMode = 'wholesale';
        wholesaleUnlocked = userData.unlocked === true;
        saveState();
        if (window.VFS_UPDATE_LOCK_UI) window.VFS_UPDATE_LOCK_UI();
        renderProducts(null);
        if (wholesaleUnlocked) {
          toast(`Welcome back, ${wholesaleUser.name}!`);
        }
      } else {
        // Pre-fill profile registration inside lock card
        tempPhone = user.phoneNumber || '';
        const nameEl = $('#royalRegName');
        const phoneEl = $('#royalRegPhone');
        if (nameEl) nameEl.value = user.displayName || '';
        if (phoneEl) phoneEl.value = tempPhone;
        window._googleUser = user;
        
        // Show registration screen inside lock card
        const screens = ['royalScreenTerms', 'royalScreenAuth', 'royalScreenRegister', 'royalScreenUnlock'];
        screens.forEach(id => {
          const el = $('#' + id);
          if (el) el.style.display = (id === 'royalScreenRegister') ? 'block' : 'none';
        });
      }
    }
  }).catch((err) => {
    console.error("Redirect Sign-in error:", err);
    toast("Sign in failed: " + err.message);
  });
}
// NOTE: handleGoogleRedirectResult and checkWholesaleStatus are now called
// from inside initApp() after Firestore is confirmed ready — no setTimeout lag.

function saveState() {
  localStorage.setItem('vfs_cart', JSON.stringify(cart));
  localStorage.setItem('vfs_wl', JSON.stringify(wishlist));
  localStorage.setItem('vfs_user_mode', shoppingMode);
  localStorage.setItem('vfs_shopping_mode', shoppingMode);
  if (wholesaleUser) {
    localStorage.setItem('vfs_wholesale_user', JSON.stringify(wholesaleUser));
  } else {
    localStorage.removeItem('vfs_wholesale_user');
  }
  localStorage.setItem('vfs_wholesale_unlocked', wholesaleUnlocked ? 'true' : 'false');
}

// ── Toast ──
function toast(msg) {
  const box = $('#toastBox');
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 12 2 2 4-4"/><circle cx="12" cy="12" r="10"/></svg>${msg}`;
  box.appendChild(t);
  requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 2800);
}

// ── Announcement Bar Rotation ──
(function initAnnouncement() {
  const slides = $$('#annSlider .announcement-slide');
  if (slides.length < 2) return;
  let idx = 0;
  setInterval(() => {
    slides[idx].classList.remove('active');
    idx = (idx + 1) % slides.length;
    slides[idx].classList.add('active');
  }, 3000);
})();

// ── Sticky Header Shadow ──
window.addEventListener('scroll', () => {
  $('#siteHeader').classList.toggle('scrolled', window.scrollY > 10);
});

// ── Hero Slider with Live Cloud Sync ──
let heroSliderTimer = null;
window.loadDynamicHeroBanners = async function() {
  const slider = $('#heroSlider');
  if (!slider) return;

  try {
    const customBanners = await window.VFS_DB.getBanners();
    if (customBanners && customBanners.length > 0) {
      slider.innerHTML = customBanners.map((b, i) => `
        <div class="hero-slide ${i === 0 ? 'active' : ''}">
          <a href="${b.link || '#categories'}" class="hero-banner-link" aria-label="Shop VFS Jewels Collection">
            <img src="${b.url}" alt="VFS Jewels Luxury Jewellery" ${i === 0 ? 'fetchpriority="high"' : ''}>
          </a>
        </div>
      `).join('');
    } else {
      slider.innerHTML = `
        <div class="hero-slide active">
          <a href="#categories" class="hero-banner-link" aria-label="Shop VFS Jewels Collection - Dark Theme">
            <img src="assets/vfsbanner01.jpg" alt="VFS Jewels Premium Korean &amp; Imitation Jewellery - Dark Theme" fetchpriority="high">
          </a>
        </div>
        <div class="hero-slide">
          <a href="#categories" class="hero-banner-link" aria-label="Shop VFS Jewels Collection - Light Theme">
            <img src="assets/vfsbanner02.png" alt="VFS Jewels Premium Korean &amp; Imitation Jewellery - Light Theme">
          </a>
        </div>
      `;
    }
  } catch(e) {
    console.warn("Could not load dynamic banners, using fallback:", e);
  }

  const slides = $$('#heroSlider .hero-slide');
  const dotsContainer = $('#heroDots');
  const prevBtn = $('#heroPrev');
  const nextBtn = $('#heroNext');
  if (!slides.length) return;

  // Single banner handling: hide controls and stop timer
  if (slides.length <= 1) {
    if (prevBtn) prevBtn.style.display = 'none';
    if (nextBtn) nextBtn.style.display = 'none';
    if (dotsContainer) dotsContainer.style.display = 'none';
    if (heroSliderTimer) clearInterval(heroSliderTimer);
    return;
  } else {
    if (prevBtn) prevBtn.style.display = '';
    if (nextBtn) nextBtn.style.display = '';
    if (dotsContainer) dotsContainer.style.display = '';
  }

  if (dotsContainer) dotsContainer.innerHTML = '';
  slides.forEach((_, i) => {
    const dot = document.createElement('button');
    dot.className = 'hero-dot' + (i === 0 ? ' active' : '');
    dot.setAttribute('aria-label', `Slide ${i + 1}`);
    dot.addEventListener('click', () => goSlide(i));
    if (dotsContainer) dotsContainer.appendChild(dot);
  });

  let cur = 0;
  function goSlide(n) {
    slides[cur].classList.remove('active');
    if (dotsContainer && dotsContainer.children[cur]) {
      dotsContainer.children[cur].classList.remove('active');
    }
    cur = (n + slides.length) % slides.length;
    slides[cur].classList.add('active');
    if (dotsContainer && dotsContainer.children[cur]) {
      dotsContainer.children[cur].classList.add('active');
    }
  }

  if (prevBtn) prevBtn.onclick = (e) => { e.preventDefault(); goSlide(cur - 1); resetTimer(); };
  if (nextBtn) nextBtn.onclick = (e) => { e.preventDefault(); goSlide(cur + 1); resetTimer(); };

  if (slider && !slider._hasTouchBound) {
    slider._hasTouchBound = true;
    let startX = 0;
    slider.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
    }, { passive: true });
    slider.addEventListener('touchend', (e) => {
      const endX = e.changedTouches[0].clientX;
      const diff = startX - endX;
      if (Math.abs(diff) > 40) {
        if (diff > 0) goSlide(cur + 1);
        else goSlide(cur - 1);
        resetTimer();
      }
    }, { passive: true });
  }

  function resetTimer() {
    if (heroSliderTimer) clearInterval(heroSliderTimer);
    heroSliderTimer = setInterval(() => goSlide(cur + 1), 5000);
  }
  resetTimer();

  // Attach real-time cloud sync listener
  const setupBannerListener = () => {
    if (window.db && !window._heroBannersListenerAttached) {
      window._heroBannersListenerAttached = true;
      try {
        window.db.collection('banners').onSnapshot(() => {
          window.loadDynamicHeroBanners();
        }, err => console.warn('Banners real-time snapshot notice:', err));
      } catch(e) {}
    }
  };
  setupBannerListener();
  if (!window._heroBannersListenerAttached) {
    const bannerSyncInterval = setInterval(() => {
      if (window.db) {
        setupBannerListener();
        clearInterval(bannerSyncInterval);
      }
    }, 1000);
    setTimeout(() => clearInterval(bannerSyncInterval), 10000);
  }
};
window.loadDynamicHeroBanners();

// ── State for Lazy Loading / Horizontal Infinite Scroll ──
const LOADED_COUNTS = {};
const BATCH_SIZE = 12;

// Global Out of Stock Timestamps Cache
if (!window.VFS_OOS_TIMESTAMPS) {
  try {
    window.VFS_OOS_TIMESTAMPS = JSON.parse(localStorage.getItem('vfs_oos_tracker') || '{}');
  } catch(e) {
    window.VFS_OOS_TIMESTAMPS = {};
  }
}

function isProductVisible(p) {
  if (!p) return false;
  const stock = getStockForProduct(p);
  
  // IN-STOCK PRODUCTS: ALWAYS 100% VISIBLE, NEVER FADE OFF
  if (stock > 0) {
    if (window.VFS_OOS_TIMESTAMPS && (window.VFS_OOS_TIMESTAMPS[p.id] || window.VFS_OOS_TIMESTAMPS[String(p.id)])) {
      delete window.VFS_OOS_TIMESTAMPS[p.id];
      delete window.VFS_OOS_TIMESTAMPS[String(p.id)];
      try {
        localStorage.setItem('vfs_oos_tracker', JSON.stringify(window.VFS_OOS_TIMESTAMPS));
      } catch(e) {}
    }
    return true;
  }
  
  // OUT-OF-STOCK PRODUCTS (stock <= 0):
  const idStr = String(p.id);
  let oosSince = p.outOfStockSince || window.VFS_OOS_TIMESTAMPS[idStr] || window.VFS_OOS_TIMESTAMPS[p.id];
  
  // If no timestamp recorded yet, start the 7-day clock from now
  if (!oosSince) {
    oosSince = Date.now();
    window.VFS_OOS_TIMESTAMPS[idStr] = oosSince;
    window.VFS_OOS_TIMESTAMPS[p.id] = oosSince;
    try {
      localStorage.setItem('vfs_oos_tracker', JSON.stringify(window.VFS_OOS_TIMESTAMPS));
    } catch(e) {}
  }
  
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const elapsed = Date.now() - Number(oosSince);
  
  // If out of stock for 7 days or more -> fade off completely from storefront
  if (elapsed >= SEVEN_DAYS_MS) {
    return false;
  }
  
  // Out of stock for less than 7 days -> remains visible with Out of Stock badge
  return true;
}

function getRetailPriceInfo(p) {
  const basePrice = p.price || 499;
  const baseMrp = p.mrp || Math.round(basePrice * 1.5);
  let currentPrice = basePrice;
  let badge = p.badge || '';
  let isSale = false;

  if (p.createdAt) {
    const now = Date.now();
    const ageMs = now - p.createdAt;
    const ageDays = ageMs / (1000 * 60 * 60 * 24);

    // Calculate the first Sunday following the createdAt timestamp
    const createdDate = new Date(p.createdAt);
    const dayOfWeek = createdDate.getDay(); 
    const daysToSunday = (7 - dayOfWeek) % 7;
    
    // Set first Sunday end timestamp (23:59:59.999)
    const nextSunday = new Date(p.createdAt);
    nextSunday.setDate(createdDate.getDate() + daysToSunday);
    nextSunday.setHours(23, 59, 59, 999);

    const firstSundayPassed = now > nextSunday.getTime();

    if (ageDays >= 28) {
      // 4 weeks: 50% price drop + Sale badge
      currentPrice = Math.round(basePrice * 0.5);
      badge = 'Sale';
      isSale = true;
    } else if (firstSundayPassed) {
      // Unsold by next Sunday: 25% price drop
      currentPrice = Math.round(basePrice * 0.75);
    }
  }

  return {
    price: currentPrice,
    mrp: baseMrp,
    badge: badge,
    isSale: isSale
  };
}

function getWholesalePrice(p) {
  if (p.wholesalePrice && typeof p.wholesalePrice === 'number' && p.wholesalePrice > 0) {
    return p.wholesalePrice;
  }
  if (p.wholesale_price && typeof p.wholesale_price === 'number' && p.wholesale_price > 0) {
    return p.wholesale_price;
  }
  const checkStr = `${p.name || ''} ${p.meta || ''} ${p.img || ''} ${p.sku || ''}`;
  const match = checkStr.match(/VFS\s*(\d+)/i);
  if (match && match[1]) {
    const extractedPrice = parseInt(match[1], 10);
    if (extractedPrice > 0 && extractedPrice < 10000) {
      return extractedPrice;
    }
  }
  return Math.round((p.price || 499) * 0.5);
}

function getCurrentProductPrice(p) {
  if (shoppingMode === 'retail') {
    return getRetailPriceInfo(p).price;
  } else {
    return getWholesalePrice(p);
  }
}

// ── Render Product Grid (Horizontal Scrolling Categories) ──
function renderProducts(filter) {
  const container = $('#categoryTracksContainer') || $('#products');
  if (!container) return;
  container.innerHTML = "";

  const fullCatalog = getFullCatalog();

  if (container.id === 'products') {
    let list = fullCatalog.filter(p => isProductVisible(p));
    if (filter && filter !== 'all' && filter !== 'bestsellers' && filter !== 'offer_stock') {
      list = list.filter(p => p.cat === filter);
    }
    if (filter === 'bestsellers') {
      list = [...list].sort((a, b) => (b.reviews || 0) - (a.reviews || 0));
    }
    if (filter === 'offer_stock') {
      list = list.filter(p => p.offerStock || p.cat === 'offer_stock');
    }
    container.innerHTML = list.map(p => getProductCardHtml(p)).join('');
    attachProductListeners(container);
    return;
  }
  
  let categories = [];
  if (filter && filter !== 'all' && filter !== 'sale') {
    categories = [filter];
  } else {
    categories = getAllCategories().filter(c => c !== 'offer_stock');
  }

  categories.forEach(cat => {
    let list = fullCatalog.filter(p => {
      if (!isProductVisible(p)) return false;
      return String(p.cat || '').toLowerCase() === String(cat).toLowerCase();
    });
    if (filter === 'sale') {
      list = list.filter(p => {
        const info = getRetailPriceInfo(p);
        return info && info.badge === '50% OFF';
      });
    }
    if (list.length === 0) return;

    // Reset loaded count for this category when full catalog renders/filters
    LOADED_COUNTS[cat] = BATCH_SIZE;
    const visibleList = list.slice(0, BATCH_SIZE);

    const bannerInfo = CATEGORY_BANNERS[cat] || { 
      title: formatCategoryLabel(cat), 
      desc: `Premium handcrafted anti-tarnish ${formatCategoryLabel(cat).toLowerCase()} by VFS Jewels.` 
    };

    const section = document.createElement('section');
    section.className = 'cat-track-section';
    
    const catTitle = cat.charAt(0).toUpperCase() + cat.slice(1);
    
    section.innerHTML = `
      <div class="cat-track-header">
        <div>
          <h2 class="cat-track-title">✨ ${catTitle}</h2>
          <p class="cat-track-sub">Handcrafted premium wholesale pieces</p>
        </div>
        <a href="#category/${cat}" class="cat-track-viewall">View All →</a>
      </div>
      <div class="cat-track-slider-wrapper">
        <button class="track-nav-btn prev" aria-label="Previous">&lt;</button>
        <div class="cat-track-slider" id="track-${cat}">
          ${visibleList.map(p => {
            const isWL = wishlist.includes(p.id);
            const minQty = p.moq ? parseInt(p.moq) : 1;
            const isOOS = getStockForProduct(p) <= 0;
            
            const wsUnlockedNow = (typeof wholesaleUnlocked !== 'undefined' && wholesaleUnlocked) || localStorage.getItem('vfs_wholesale_unlocked') === 'true';
            const wsPrice = getWholesalePrice(p);
            const retailMrp = p.mrp || Math.round(wsPrice * 2.5);
            const off = pct(wsPrice, retailMrp);
            
            let priceHtml = wsUnlockedNow
              ? `
              <span class="price-now" style="color:var(--color-primary); font-weight:800; font-size:1.15rem;">${fmt(wsPrice)}</span>
              <span class="price-was">${fmt(retailMrp)}</span>
              <span class="price-off">${off}% OFF</span>
            `
              : `
              <span class="price-now" style="color:var(--color-secondary); font-weight:800; font-size:1.05rem;">🔒 Unlock Rate</span>
              <span class="price-was">MRP ${fmt(retailMrp)}</span>
            `;
            let quickActionHtml = `<div class="p-quick" data-add="${p.id}">Add to Cart</div>`;
            
            if (isOOS) {
              quickActionHtml = `<div class="p-quick" style="background:#555;color:#ccc;cursor:not-allowed;font-weight:700;">Sold Out</div>`;
            }
            
            const dynamicBadge = p.badge || '';

            return `
              <div class="p-card" data-id="${p.id}">
                ${isOOS ? `<span class="p-badge" style="background:#ff3b30;color:#fff;">Sold Out</span>` : (dynamicBadge ? `<span class="p-badge">${dynamicBadge}</span>` : '')}
                <button class="p-wish ${isWL ? 'active' : ''}" data-wish="${p.id}">
                  <svg viewBox="0 0 24 24" fill="${isWL ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/></svg>
                </button>
                <div class="p-img-wrap">
                  <img src="${window.clOpt(p.img, 400)}" onerror="this.onerror=null;this.src='https://res.cloudinary.com/cwx4zame/image/upload/f_auto,q_auto,w_400/v1783178917/whbmflasdurxiag7au7t.jpg';" alt="${p.name}" loading="lazy">
                </div>
                <div class="p-info">
                  <div class="p-meta">${p.meta}</div>
                  <div class="p-name">${p.name}</div>
                  <div class="p-rating"><span class="stars">${stars(p.rating)}</span><span class="count">(${p.reviews})</span></div>
                  <div class="p-prices">
                    ${priceHtml}
                  </div>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>
    `;
    container.appendChild(section);

    // Attach horizontal scroll listener for lazy loading (infinite scroll)
    const scrollRow = document.getElementById(`scrollRow_${cat}`);
    if (scrollRow) {
      scrollRow.addEventListener('scroll', () => {
        // If scrolled within 300px of the right end, load the next batch
        if (scrollRow.scrollLeft + scrollRow.clientWidth >= scrollRow.scrollWidth - 300) {
          if ((LOADED_COUNTS[cat] || BATCH_SIZE) < list.length) {
            loadNextBatch(cat, list, scrollRow);
          }
        }
      });
    }
  });

  // Attach action event listeners to both wishlists, quick adds, and pdp modal triggers
  container.querySelectorAll('[data-wl]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = +btn.dataset.wl;
      if (wishlist.includes(id)) {
        wishlist = wishlist.filter(x => x !== id);
        toast('Removed from wishlist');
      } else {
        wishlist.push(id);
        toast('Added to wishlist ♡');
      }
      saveState();
      updateCounts();
      renderProducts(currentFilter);
    });
  });

  container.querySelectorAll('.inquire-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = +btn.closest('.p-card').dataset.id;
      const product = getFullCatalog().find(x => x.id === id);
      const text = `Hi VFS Jewels, I would like to inquire about the price of Kada: ${product.name} (SKU: ZU1-${product.id}).`;
      window.open(`https://api.whatsapp.com/send?phone=919025327860&text=${encodeURIComponent(text)}`, '_blank');
    });
  });

  container.querySelectorAll('[data-add]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      addToCart(+btn.dataset.add);
    });
  });

  container.querySelectorAll('.unlock-prices-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.VFS_OPEN_UNLOCK_MODAL) {
        window.VFS_OPEN_UNLOCK_MODAL();
      }
    });
  });

  container.querySelectorAll('.p-card').forEach(card => {
    card.addEventListener('click', () => {
      const id = +card.dataset.id;
      openPDP(id);
    });
  });
}

// ── Horizontal Infinite Scroll: Load and append next batch of items ──
function loadNextBatch(cat, list, scrollRow) {
  const currentCount = LOADED_COUNTS[cat] || BATCH_SIZE;
  if (currentCount >= list.length) return;

  const nextCount = currentCount + BATCH_SIZE;
  LOADED_COUNTS[cat] = nextCount;

  const newItems = list.slice(currentCount, nextCount);
  const newCardElements = [];

  newItems.forEach(p => {
    const isWL = wishlist.includes(p.id);
    
    const wsUnlockedNow = (typeof wholesaleUnlocked !== 'undefined' && wholesaleUnlocked) || localStorage.getItem('vfs_wholesale_unlocked') === 'true';
    const wsPrice = getWholesalePrice(p);
    const retailMrp = p.mrp || Math.round(wsPrice * 2.5);
    const off = pct(wsPrice, retailMrp);
    
    let priceHtml = wsUnlockedNow
      ? `
      <span class="price-now" style="color:var(--color-primary); font-weight:800; font-size:1.15rem;">${fmt(wsPrice)}</span>
      <span class="price-was">${fmt(retailMrp)}</span>
      <span class="price-off">${off}% OFF</span>
    `
      : `
      <span class="price-now" style="color:var(--color-secondary); font-weight:800; font-size:1.05rem;">🔒 Unlock Rate</span>
      <span class="price-was">MRP ${fmt(retailMrp)}</span>
    `;
    let quickActionHtml = `<div class="p-quick" data-add="${p.id}">Add to Cart</div>`;
    
    const stockVal = window.VFS_STOCK_CACHE[p.id];
    const minQty = p.moq ? parseInt(p.moq) : 1;
    const isOOS = (stockVal !== undefined && (stockVal <= 0 || stockVal < minQty));
    
    if (isOOS) {
      quickActionHtml = `<div class="p-quick" style="background:#555;color:#ccc;cursor:not-allowed;font-weight:700;">Sold Out</div>`;
    }
    
    const dynamicBadge = p.badge || '';
    
    const cardHtml = `
      <div class="p-card" data-id="${p.id}">
        ${isOOS ? `<span class="p-badge" style="background:#ff3b30;color:#fff;">Sold Out</span>` : (dynamicBadge ? `<span class="p-badge${dynamicBadge === 'Sale' ? ' sale' : ''}">${dynamicBadge}</span>` : '')}
        <button class="p-wish${isWL ? ' active' : ''}" data-wl="${p.id}" aria-label="Wishlist">
          <svg viewBox="0 0 24 24" fill="${isWL ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/></svg>
        </button>
        <div class="p-img">
          <img src="${clOpt(p.img, 380)}" alt="${p.name}" loading="lazy" decoding="async">
          ${quickActionHtml}
        </div>
        <div class="p-info">
          <div class="p-meta">${p.meta}</div>
          <div class="p-name">${p.name}</div>
          <div class="p-rating"><span class="stars">${stars(p.rating)}</span><span class="count">(${p.reviews})</span></div>
          <div class="p-prices">
            ${priceHtml}
          </div>
        </div>
      </div>
    `;
    
    const cardWrapper = document.createElement('div');
    cardWrapper.innerHTML = cardHtml.trim();
    const cardEl = cardWrapper.firstChild;
    scrollRow.appendChild(cardEl);
    newCardElements.push(cardEl);
  });

  // Bind local event listeners to the dynamically appended cards
  newCardElements.forEach(card => {
    // 1. Wishlist button
    const wlBtn = card.querySelector('[data-wl]');
    if (wlBtn) {
      wlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = +wlBtn.dataset.wl;
        if (wishlist.includes(id)) {
          wishlist = wishlist.filter(x => x !== id);
          toast('Removed from wishlist');
        } else {
          wishlist.push(id);
          toast('Added to wishlist ♡');
        }
        saveState();
        updateCounts();
        renderProducts(currentFilter);
      });
    }

    // 2. Inquire button
    const inquireBtn = card.querySelector('.inquire-btn');
    if (inquireBtn) {
      inquireBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = +card.dataset.id;
        const product = getFullCatalog().find(x => x.id === id);
        const text = `Hi VFS Jewels, I would like to inquire about the price of Kada: ${product.name} (SKU: ZU1-${product.id}).`;
        window.open(`https://api.whatsapp.com/send?phone=919025327860&text=${encodeURIComponent(text)}`, '_blank');
      });
    }

    // 3. Add to cart button
    const addBtn = card.querySelector('[data-add]');
    if (addBtn) {
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        addToCart(+addBtn.dataset.add);
      });
    }

    // 3b. Unlock prices button
    const unlockBtn = card.querySelector('.unlock-prices-btn');
    if (unlockBtn) {
      unlockBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.VFS_OPEN_UNLOCK_MODAL) {
          window.VFS_OPEN_UNLOCK_MODAL();
        }
      });
    }

    // 4. Click card to open modal details
    card.addEventListener('click', () => {
      const id = +card.dataset.id;
      openPDP(id);
    });
  });
}

let currentFilter = null;

// Helper to determine if today is within a 21-day window starting on the birthday date (YYYY-MM-DD)
function isWithinBirthdayWindow(dateString) {
  if (!dateString) return false;
  const parts = dateString.split('-');
  if (parts.length !== 3) return false;
  
  const bdayMonth = parseInt(parts[1], 10) - 1; // 0-indexed
  const bdayDay = parseInt(parts[2], 10);
  
  const today = new Date();
  const currentYear = today.getFullYear();
  
  // Construct birthday date for current year
  let bdayDate = new Date(currentYear, bdayMonth, bdayDay);
  
  // If today is before birthday, check if today is within 21 days after last year's birthday
  let diffTime = today.getTime() - bdayDate.getTime();
  let diffDays = diffTime / (1000 * 60 * 60 * 24);
  
  if (diffDays < 0) {
    const lastYearBday = new Date(currentYear - 1, bdayMonth, bdayDay);
    diffTime = today.getTime() - lastYearBday.getTime();
    diffDays = diffTime / (1000 * 60 * 60 * 24);
  }
  
  return diffDays >= 0 && diffDays <= 21;
}

function isTodayBirthday(dateString) {
  if (!dateString) return false;
  const parts = dateString.split('-');
  if (parts.length !== 3) return false;
  const bdayMonth = parseInt(parts[1], 10);
  const bdayDay = parseInt(parts[2], 10);
  const today = new Date();
  return bdayMonth === (today.getMonth() + 1) && bdayDay === today.getDate();
}

function formatBdayDate(dateString) {
  const parts = dateString.split('-');
  if (parts.length !== 3) return dateString;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = parseInt(parts[2], 10);
  const month = monthNames[parseInt(parts[1], 10) - 1];
  return `${day} ${month}`;
}

// ── Category Routing & Page Handling ──
function getProductCardHtml(p) {
  const isWL = wishlist.includes(p.id);
  const minQty = p.moq ? parseInt(p.moq) : 1;
  const isOOS = getStockForProduct(p) <= 0;
  
  const wsUnlockedNow = (typeof wholesaleUnlocked !== 'undefined' && wholesaleUnlocked) || localStorage.getItem('vfs_wholesale_unlocked') === 'true';
  const wsPrice = getWholesalePrice(p);
  const retailMrp = p.mrp || Math.round(wsPrice * 2.5);
  const off = pct(wsPrice, retailMrp);
  
  let priceHtml = wsUnlockedNow
    ? `
    <span class="price-now" style="color:var(--color-primary); font-weight:800; font-size:1.15rem;">${fmt(wsPrice)}</span>
    <span class="price-was">${fmt(retailMrp)}</span>
    <span class="price-off">${off}% OFF</span>
  `
    : `
    <span class="price-now" style="color:var(--color-secondary); font-weight:800; font-size:1.05rem;">🔒 Unlock Rate</span>
    <span class="price-was">MRP ${fmt(retailMrp)}</span>
  `;
  let quickActionHtml = `<div class="p-quick" data-add="${p.id}">Add to Cart</div>`;
  
  if (isOOS) {
    quickActionHtml = `<div class="p-quick" style="background:#555;color:#ccc;cursor:not-allowed;font-weight:700;">Sold Out</div>`;
  }
  
  const dynamicBadge = p.badge || '';
  
  return `
    <div class="p-card" data-id="${p.id}">
      ${isOOS ? `<span class="p-badge" style="background:#ff3b30;color:#fff;">Sold Out</span>` : (dynamicBadge ? `<span class="p-badge${dynamicBadge === 'Sale' ? ' sale' : ''}">${dynamicBadge}</span>` : '')}
      <button class="p-wish${isWL ? ' active' : ''}" data-wl="${p.id}" aria-label="Wishlist">
        <svg viewBox="0 0 24 24" fill="${isWL ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/></svg>
      </button>
      <div class="p-img">
        <img src="${clOpt(p.img, 380)}" alt="${p.name}" loading="lazy" decoding="async">
        ${quickActionHtml}
      </div>
      <div class="p-info">
        <div class="p-meta">${p.meta}</div>
        <div class="p-name">${p.name}</div>
        <div class="p-rating"><span class="stars">${stars(p.rating)}</span><span class="count">(${p.reviews})</span></div>
        <div class="p-prices">
          ${priceHtml}
        </div>
      </div>
    </div>`;
}

function attachProductListeners(container) {
  if (!container) return;
  
  container.querySelectorAll('[data-wl]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = +btn.dataset.wl;
      if (wishlist.includes(id)) {
        wishlist = wishlist.filter(x => x !== id);
        toast('Removed from wishlist');
      } else {
        wishlist.push(id);
        toast('Added to wishlist ♡');
      }
      saveState();
      updateCounts();
      handleRouting();
    });
  });
  
  container.querySelectorAll('.p-quick[data-add]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = +btn.dataset.add;
      addToCart(id);
    });
  });

  container.querySelectorAll('.unlock-prices-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.VFS_OPEN_UNLOCK_MODAL) {
        window.VFS_OPEN_UNLOCK_MODAL();
      }
    });
  });

  container.querySelectorAll('.p-card').forEach(card => {
    card.addEventListener('click', () => {
      const id = +card.dataset.id;
      openPDP(id);
    });
  });
}

function showCategoryPage(cat) {
  const bannersInfo = CATEGORY_BANNERS[cat] || {
    title: formatCategoryLabel(cat),
    desc: `Premium handcrafted anti-tarnish ${formatCategoryLabel(cat).toLowerCase()} by VFS Jewels.`,
    img: "assets/hero_banner.webp"
  };

  const breadcrumb = $('#catBreadcrumb');
  if (breadcrumb) breadcrumb.textContent = bannersInfo.title;
  
  const heroTitle = $('#catHeroTitle');
  if (heroTitle) heroTitle.textContent = bannersInfo.title;
  
  const heroDesc = $('#catHeroDesc');
  if (heroDesc) heroDesc.textContent = bannersInfo.desc;

  const heroTag = $('#catHeroTag');
  if (heroTag) heroTag.textContent = cat;
  
  const heroBg = $('#catHeroBg');
  if (heroBg) {
    if (bannersInfo.img) {
      heroBg.style.backgroundImage = `url('${clOpt(bannersInfo.img, 1200)}')`;
      heroBg.style.display = 'block';
    } else {
      heroBg.style.backgroundImage = 'none';
      heroBg.style.display = 'none';
    }
  }

  const categoryProducts = getFullCatalog().filter(p => {
    if (!isProductVisible(p)) return false;
    if (cat === 'offer_stock') {
      return p.cat === 'offer_stock' || p.offerStock || p.badge === 'Offer Stock' || p.badge === 'Sale';
    }
    return String(p.cat || '').toLowerCase() === String(cat).toLowerCase();
  });

  const bestSellers = [...categoryProducts]
    .sort((a, b) => (b.reviews || 0) - (a.reviews || 0))
    .slice(0, 4);

  const bestGrid = $('#catBestsellersGrid');
  const bestSec = $('#catBestsellersSection');
  if (bestGrid) {
    if (bestSellers.length > 0) {
      bestGrid.innerHTML = bestSellers.map(p => getProductCardHtml(p)).join('');
      attachProductListeners(bestGrid);
      if (bestSec) bestSec.style.display = 'block';
    } else {
      if (bestSec) bestSec.style.display = 'none';
    }
  }

  const allGrid = $('#catAllProductsGrid');
  if (allGrid) {
    if (categoryProducts.length === 0) {
      allGrid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:48px 20px;background:rgba(212,175,55,0.06);border:1px dashed rgba(212,175,55,0.4);border-radius:12px;">
        <p style="font-size:1.6rem;font-weight:700;margin:0 0 8px;">No products currently available in this collection</p>
        <p style="font-size:1.25rem;color:#777;margin:0 0 18px;">Check back soon for new drops or explore all our designs.</p>
        <button onclick="showHomePage()" style="background:#121212;color:#D4AF37;border:1px solid #D4AF37;padding:10px 22px;border-radius:6px;font-weight:700;cursor:pointer;">Browse All Collections</button>
      </div>`;
    } else {
      allGrid.innerHTML = categoryProducts.map(p => getProductCardHtml(p)).join('');
      attachProductListeners(allGrid);
    }
  }

  const elsToHide = [
    '.hero-section', '.delivery-strip', '.categories-section', 
    '.banners-section', '.brand-story-section', '.products-section', 
    '.trust-section', '#instaReelsSection', '#shelfNewArrivals', 
    '#shelfBestSellers', '#shelfSale', '.testimonials-section'
  ];
  elsToHide.forEach(sel => {
    const el = document.querySelector(sel);
    if (el) el.style.display = 'none';
  });

  const catView = $('#categoryPageView');
  if (catView) catView.style.display = 'block';

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showHomePage() {
  const catView = $('#categoryPageView');
  if (catView) catView.style.display = 'none';

  const sectionsToDisplay = [
    '.hero-section', '.delivery-strip', '.categories-section', 
    '.banners-section', '.brand-story-section', '.products-section', 
    '.trust-section', '.testimonials-section', '#shelfNewArrivals', 
    '#shelfBestSellers', '#shelfSale', '#instaReelsSection'
  ];
  sectionsToDisplay.forEach(sel => {
    const el = document.querySelector(sel);
    if (el) el.style.display = 'block';
  });

  renderProducts(currentFilter);
}

function handleRouting() {
  const hash = window.location.hash;
  if (hash.startsWith('#category=')) {
    const cat = hash.split('=')[1];
    showCategoryPage(cat);
  } else {
    showHomePage();
  }
}

window.addEventListener('hashchange', handleRouting);
window.addEventListener('load', handleRouting);

// ── Category Click ──
$$('.cat-item').forEach(el => {
  el.addEventListener('click', () => {
    const cat = el.dataset.cat;
    if (cat === 'all') {
      window.location.hash = '';
      setTimeout(() => {
        document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    } else {
      window.location.hash = '#category=' + cat;
    }
  });
});

// All links with data-filter attributes
$$('a[data-filter]').forEach(a => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    const filter = a.dataset.filter;
    if (filter === 'all') {
      window.location.hash = '';
      setTimeout(() => {
        document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    } else {
      window.location.hash = '#category=' + filter;
    }
  });
});

window.filterCat = function(cat) {
  if (cat === 'all') {
    window.location.hash = '';
    setTimeout(() => {
      document.getElementById('products')?.scrollIntoView({ behavior: 'smooth' });
    }, 50);
  } else {
    window.location.hash = '#category=' + cat;
  }
};

// ── REUSABLE FLY-TO-CART ANIMATION ──
function animateFlyToCart(sourceImg, callback) {
  try {
    const cartBtn = document.querySelector('#openCart') || document.querySelector('.cart-icon');
    if (!sourceImg || !cartBtn) {
      if (callback) callback();
      return;
    }

    const imgRect = sourceImg.getBoundingClientRect();
    const cartRect = cartBtn.getBoundingClientRect();

    if (imgRect.width === 0 || imgRect.height === 0) {
      if (callback) callback();
      return;
    }

    const clone = sourceImg.cloneNode(true);
    clone.className = 'vfs-fly-to-cart-clone';
    clone.style.top = `${imgRect.top}px`;
    clone.style.left = `${imgRect.left}px`;
    clone.style.width = `${imgRect.width}px`;
    clone.style.height = `${imgRect.height}px`;
    clone.style.opacity = '1';
    clone.style.transform = 'scale(1) rotate(0deg)';

    document.body.appendChild(clone);
    clone.getBoundingClientRect();

    const destX = cartRect.left + (cartRect.width / 2) - 15;
    const destY = cartRect.top + (cartRect.height / 2) - 15;

    requestAnimationFrame(() => {
      clone.style.top = `${destY}px`;
      clone.style.left = `${destX}px`;
      clone.style.width = '30px';
      clone.style.height = '30px';
      clone.style.opacity = '0.3';
      clone.style.transform = 'scale(0.25) rotate(360deg)';
    });

    setTimeout(() => {
      if (clone && clone.parentNode) {
        clone.parentNode.removeChild(clone);
      }
      
      cartBtn.classList.add('vfs-cart-bounce');
      const badge = document.querySelector('#cartCount');
      if (badge) badge.classList.add('vfs-badge-pulse');
      
      setTimeout(() => {
        cartBtn.classList.remove('vfs-cart-bounce');
        if (badge) badge.classList.remove('vfs-badge-pulse');
      }, 450);

      if (callback) callback();
    }, 750);
  } catch (e) {
    console.error("Fly-to-cart animation fallback:", e);
    if (callback) callback();
  }
}
window.animateFlyToCart = animateFlyToCart;

// ── Cart Logic ──
function addToCart(id, qty = 1, sourceImg = null) {
  const p = getFullCatalog().find(x => x.id === id);
  if (!p) return;

  let flyImg = sourceImg;
  if (!flyImg) {
    const card = document.querySelector(`.p-card[data-id="${id}"]`);
    if (card) flyImg = card.querySelector('img');
  }
  if (!flyImg) {
    const pdpImg = document.querySelector('#pdpMainImg img');
    if (pdpImg) flyImg = pdpImg;
  }

  const cachedStock = window.VFS_STOCK_CACHE[id] !== undefined ? window.VFS_STOCK_CACHE[id] : window.VFS_STOCK_CACHE[String(id)];
  const stock = (cachedStock !== undefined && cachedStock !== null) ? Number(cachedStock) : (p.stock !== undefined ? Number(p.stock) : 99);

  if (stock <= 0) {
    toast(`⚠️ "${p.name || 'Item'}" is sold out!`);
    return;
  }

  const existing = cart.find(c => c.id === id || String(c.id) === String(id));
  const currentQty = existing ? existing.qty : 0;
  const newQty = currentQty + qty;

  if (newQty > stock) {
    toast(`Only ${stock} pcs available in stock.`);
    return;
  }

  const minQty = (p && p.moq) ? parseInt(p.moq) : 1;
  if (existing) {
    existing.qty = newQty;
    existing.addedAt = Date.now();
  } else {
    const finalQty = Math.max(newQty, minQty);
    if (finalQty > stock) {
      if (stock < minQty) {
        toast(`Cannot add: Stock is ${stock} pcs, but Minimum Order Quantity (MOQ) is ${minQty} pcs.`);
        return;
      }
      cart.push({ id: p.id, qty: stock, addedAt: Date.now() });
    } else {
      cart.push({ id: p.id, qty: finalQty, addedAt: Date.now() });
    }
  }
  animateFlyToCart(flyImg, () => {
    saveState();
    updateCounts();
    renderCart();
    const totalCount = cart.reduce((sum, item) => sum + item.qty, 0);
    const fullCat = getFullCatalog();
    const totalPrice = cart.reduce((sum, item) => {
      const itemP = fullCat.find(x => x.id === item.id);
      return sum + (itemP ? getCurrentProductPrice(itemP) * item.qty : 0);
    }, 0);
    toast(`Added to cart ✓ &nbsp;•&nbsp; ${fmt(totalPrice)}`);
  });
}

function renderCart() {
  const body = $('#cartBody');
  const foot = $('#cartFoot');

  if (!cart.length) {
    body.innerHTML = `<div class="dw-empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/></svg><p>Your cart is empty</p></div>`;
    foot.style.display = 'none';
    return;
  }

  foot.style.display = '';
  let total = 0;
  const fullCatalog = getFullCatalog();

  body.innerHTML = cart.map(ci => {
    const p = fullCatalog.find(x => x.id === ci.id);
    if (!p) return '';
    const unitPrice = getCurrentProductPrice(p);
    total += unitPrice * ci.qty;
    return `
      <div class="dw-item" data-id="${p.id}">
        <img class="dw-item-img dw-pdp-link" src="${clOpt(p.img, 150)}" alt="${p.name}" style="cursor:pointer">
        <div>
          <div class="dw-item-meta">${p.meta}</div>
          <div class="dw-item-name dw-pdp-link" style="cursor:pointer">${p.name}</div>
          <div class="dw-item-price">${fmt(unitPrice)}</div>
          <div class="qty-ctrl">
            <button data-qty="${p.id}" data-d="-1">−</button>
            <span>${ci.qty}</span>
            <button data-qty="${p.id}" data-d="1">+</button>
          </div>
        </div>
        <button class="dw-rm" data-rm="${p.id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
      </div>`;
  }).join('');

  // Mobile Gesture Navigation: enhance wholesale cart items with swipe actions & reorder handles
  if (window.VFSGestures && typeof window.VFSGestures.enhanceCartItems === 'function') {
    try { window.VFSGestures.enhanceCartItems(); } catch(e) {}
  }

  $('#cartTotal').textContent = fmt(total);

  const moqWarning = $('#cartMoqWarning');
  const checkoutBtn = $('#checkoutBtn');
  const cartNotice = document.getElementById('cartPauseNoticeBox');
  if (window.isPaymentsPaused && window.isPaymentsPaused()) {
    if (moqWarning) moqWarning.style.display = 'none';
    if (cartNotice) cartNotice.style.display = 'block';
    checkoutBtn.style.opacity = '0.65';
    checkoutBtn.style.cursor = 'not-allowed';
    checkoutBtn.innerHTML = '<span>Orders Temporarily Paused ⏸️</span>';
  } else {
    if (cartNotice) cartNotice.style.display = 'none';
    if (shoppingMode === 'wholesale') {
      const minOrder = 1000;
      if (total < minOrder) {
        const remaining = minOrder - total;
        if (moqWarning) {
          moqWarning.textContent = `Wholesale MOQ is ₹1,000. Add ${fmt(remaining)} more to proceed.`;
          moqWarning.style.display = 'block';
        }
        checkoutBtn.style.opacity = '0.5';
        checkoutBtn.style.cursor = 'not-allowed';
      } else {
        if (moqWarning) moqWarning.style.display = 'none';
        checkoutBtn.style.opacity = '1';
        checkoutBtn.style.cursor = 'pointer';
      }
    } else {
      if (moqWarning) moqWarning.style.display = 'none';
      checkoutBtn.style.opacity = '1';
      checkoutBtn.style.cursor = 'pointer';
    }
  }

  // Qty buttons
  body.querySelectorAll('[data-qty]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = +btn.dataset.qty;
      const d = +btn.dataset.d;
      const ci = cart.find(c => c.id === id);
      if (ci) {
        const p = getFullCatalog().find(x => x.id === id);
        const minQty = (p && p.moq) ? parseInt(p.moq) : 1;
        if (d === -1 && ci.qty + d < minQty) {
          toast(`Minimum quantity for this item is ${minQty} pcs`);
          return;
        }
        if (d === 1) {
          const stock = window.VFS_STOCK_CACHE[id];
          if (stock !== undefined && ci.qty + d > stock) {
            toast(`Only ${stock} pcs available in stock.`);
            return;
          }
        }
        ci.qty += d;
        ci.addedAt = Date.now();
        if (ci.qty < 1) cart = cart.filter(c => c.id !== id);
      }
      saveState();
      updateCounts();
      renderCart();
    });
  });

  // Remove buttons
  body.querySelectorAll('[data-rm]').forEach(btn => {
    btn.addEventListener('click', () => {
      cart = cart.filter(c => c.id !== +btn.dataset.rm);
      saveState();
      updateCounts();
      renderCart();
      toast('Item removed');
    });
  });

  // PDP links click
  body.querySelectorAll('.dw-pdp-link').forEach(el => {
    el.addEventListener('click', () => {
      const id = +el.closest('.dw-item').dataset.id;
      if (id === 99) return; // ignore gift wrap item
      closeDrawer('cart');
      openPDP(id);
    });
  });
}

// ── Wishlist Drawer ──
function renderWishlist() {
  const body = $('#wlBody');
  if (!wishlist.length) {
    body.innerHTML = `<div class="dw-empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/></svg><p>Your wishlist is empty</p></div>`;
    return;
  }

  const fullCatalog = getFullCatalog();
  body.innerHTML = wishlist.map(id => {
    const p = fullCatalog.find(x => x.id === id);
    if (!p) return '';
    const isOos = getStockForProduct(p) <= 0;
    return `
      <div class="dw-item" data-id="${p.id}">
        <img class="dw-item-img dw-pdp-link" src="${clOpt(p.img, 150)}" alt="${p.name}" style="cursor:pointer">
        <div>
          <div class="dw-item-meta">${p.meta}</div>
          <div class="dw-item-name dw-pdp-link" style="cursor:pointer">${p.name}</div>
          <div class="dw-item-price">${fmt(p.price)} <span class="price-was" style="font-weight:400">${fmt(p.mrp)}</span></div>
          ${isOos
            ? `<button disabled style="margin-top:6px;padding:6px 16px;background:#6b7280;color:#fff;border-radius:4px;font-size:1.1rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;opacity:0.75;cursor:not-allowed;">Out of Stock</button>`
            : `<button style="margin-top:6px;padding:6px 16px;background:#121212;color:#D4AF37;border-radius:4px;font-size:1.1rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em" data-wl-add="${p.id}">Add to Cart</button>`}
        </div>
        <button class="dw-rm" data-wl-rm="${p.id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </div>`;
  }).join('');

  body.querySelectorAll('[data-wl-add]').forEach(btn => {
    btn.addEventListener('click', () => {
      addToCart(+btn.dataset.wlAdd);
    });
  });

  body.querySelectorAll('[data-wl-rm]').forEach(btn => {
    btn.addEventListener('click', () => {
      wishlist = wishlist.filter(x => x !== +btn.dataset.wlRm);
      saveState();
      updateCounts();
      renderWishlist();
      renderProducts(currentFilter);
      toast('Removed from wishlist');
    });
  });

  // PDP links click
  body.querySelectorAll('.dw-pdp-link').forEach(el => {
    el.addEventListener('click', () => {
      const id = +el.closest('.dw-item').dataset.id;
      closeDrawer('wl');
      openPDP(id);
    });
  });
}

// ── Testimonials ──
// ── Google Reviews Auto-Scroll Marquee ──
async function renderTestimonials() {
  const container = $('#googleReviewsMarquee');
  if (!container) return;
  
  let approvedReviews = [];
  try {
    const list = await window.VFS_DB.getReviews();
    approvedReviews = list.filter(r => r.status === 'approved');
  } catch(e) {
    console.error("Failed to load custom testimonials:", e);
  }

  const customTestimonials = approvedReviews.map(r => ({
    name: r.name,
    text: r.text,
    rating: r.rating || 5,
    fileUrl: r.fileUrl,
    fileType: r.fileType
  }));

  const allReviews = [...TESTIMONIALS, ...customTestimonials];
  
  // Duplicate list to achieve continuous infinite scroll loop
  const list = [...allReviews, ...allReviews];
  container.innerHTML = list.map(t => {
    let mediaHtml = '';
    if (t.fileUrl) {
      if (t.fileType === 'video') {
        mediaHtml = `
          <div style="margin-top: 8px; text-align: center;">
            <video src="${t.fileUrl}" style="max-height: 80px; max-width: 100%; border-radius: 4px;" controls muted></video>
          </div>`;
      } else {
        mediaHtml = `
          <div style="margin-top: 8px; text-align: center;">
            <img src="${t.fileUrl}" style="max-height: 80px; max-width: 100%; border-radius: 4px; object-fit: cover;">
          </div>`;
      }
    }

    const starsHtml = '★'.repeat(t.rating || 5) + '☆'.repeat(5 - (t.rating || 5));

    return `
      <div class="review-marquee-card" style="min-width: 220px; display: inline-block; vertical-align: top; margin-right: 15px;">
        <div class="rev-card-head">
          <span class="rev-card-name">${t.name}</span>
          <span class="rev-card-badge">Verified Buyer</span>
        </div>
        <div class="rev-card-stars" style="color: var(--color-secondary);">${starsHtml}</div>
        <div class="rev-card-text">"${t.text}"</div>
        ${mediaHtml}
      </div>`;
  }).join('');
}

// ── Update Badge Counts ──
function updateCounts() {
  const cCount = cart.reduce((s, c) => s + c.qty, 0);
  const cartCountEl = $('#cartCount');
  if (cartCountEl) cartCountEl.textContent = cCount;
  const cartCTEl = $('#cartCT');
  if (cartCTEl) cartCTEl.textContent = cCount;
  const wlCountEl = $('#wlCount');
  if (wlCountEl) wlCountEl.textContent = wishlist.length;
  const wlCTEl = $('#wlCT');
  if (wlCTEl) wlCTEl.textContent = wishlist.length;
}

// ── Drawer Open/Close & Profile Hub ──
function renderProfileHub() {
  const profileBody = $('#profileBody');
  if (!profileBody) return;

  const storedUser = localStorage.getItem('vfs_wholesale_user');
  let user = null;
  try {
    user = storedUser ? JSON.parse(storedUser) : null;
  } catch (e) {
    user = null;
  }

  const walletVal = (typeof getWalletBalance === 'function') ? getWalletBalance() : (user ? (user.walletBalance || 0) : 0);
  const isWholesale = shoppingMode === 'wholesale';
  const wlCount = wishlist.length;

  const userName = user ? (user.name || 'Reseller Partner') : 'Valued Customer';
  const userPhone = user ? (user.phone || '') : '';
  const shopName = user ? (user.shopName || user.businessName || '') : '';

  const avatarChar = userName ? userName.charAt(0).toUpperCase() : '👑';
  const avatarEl = $('#profileAvatarText');
  if (avatarEl) avatarEl.textContent = avatarChar;

  const headerName = $('#profileHeaderName');
  if (headerName) headerName.textContent = userName;

  const headerSub = $('#profileHeaderSub');
  if (headerSub) headerSub.textContent = isWholesale ? (shopName ? `🏬 ${shopName}` : '👑 Wholesale Business Member') : '✨ Retail Preferred Member';

  profileBody.innerHTML = `
    <!-- User Info Card -->
    <div class="profile-hub-card" id="pHubUserCard" style="background:linear-gradient(135deg, #11141e 0%, #1e1b15 100%); color:#ffffff; border:1.5px solid #D4AF37; padding:18px; border-radius:14px; margin-bottom:14px; box-shadow:0 6px 20px rgba(0,0,0,0.25); cursor:pointer;" title="Tap to switch shopping preference">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <div>
          <h4 style="margin:0; font-size:1.4rem; color:#ffffff; font-weight:800;">${userName}</h4>
          ${userPhone ? `<p style="margin:4px 0 0 0; font-size:1.1rem; color:#e0e0e0; font-weight:500;">📞 ${userPhone}</p>` : ''}
          ${shopName ? `<p style="margin:4px 0 0 0; font-size:1.1rem; color:#D4AF37; font-weight:700;">🏬 ${shopName}</p>` : ''}
        </div>
        <span style="background:#D4AF37; color:#121212; font-size:0.85rem; font-weight:900; padding:5px 12px; border-radius:20px; text-transform:uppercase; letter-spacing:0.04em;">
          ${isWholesale ? '👑 Wholesale' : '✨ Retail'}
        </span>
      </div>
    </div>

    <!-- Wallet Balance Banner -->
    <div class="profile-wallet-banner" id="pHubWalletBanner" style="background:linear-gradient(135deg, #181510 0%, #2b2212 100%); border:1.5px solid #D4AF37; padding:18px; border-radius:14px; margin-bottom:16px; color:#ffffff; box-shadow:0 6px 20px rgba(0,0,0,0.25); cursor:pointer;">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:2rem;">👛</span>
          <div>
            <div style="font-size:0.9rem; color:#D4AF37; font-weight:800; text-transform:uppercase; letter-spacing:0.05em;">VFS CUSTOMER WALLET</div>
            <div style="font-size:2rem; font-weight:900; color:#ffffff;">₹${walletVal}</div>
          </div>
        </div>
        <button id="pHubOpenWallet" style="background:#D4AF37; color:#121212; border:none; padding:10px 18px; border-radius:8px; font-weight:900; cursor:pointer; font-size:1.05rem; box-shadow:0 4px 12px rgba(212,175,55,0.35);">
          Open Wallet
        </button>
      </div>
      <p style="font-size:0.95rem; color:rgba(255,255,255,0.85); margin:0; font-weight:500;">Includes Advance Credits &amp; Refund Balances.</p>
    </div>

    <!-- Action Links -->
    <div style="display:flex; flex-direction:column; gap:12px;">
      <div class="profile-menu-item" id="pHubWishlist" style="cursor:pointer;">
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:1.4rem;">❤️</span>
          <span>My Saved Wishlist</span>
        </div>
        <span style="background:#D4AF37 !important; color:#121212 !important; padding:4px 14px !important; border-radius:20px !important; font-weight:900 !important; font-size:0.95rem !important;">${wlCount} ${wlCount === 1 ? 'item' : 'items'}</span>
      </div>

      <div class="profile-menu-item" id="pHubTracking" style="cursor:pointer;">
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:1.4rem;">📦</span>
          <span>Track Order &amp; Shipments</span>
        </div>
        <span style="color:#D4AF37; font-weight:800; font-size:1.2rem;">&rarr;</span>
      </div>

      <div class="profile-menu-item" id="pHubSwitchMode" style="cursor:pointer;">
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:1.4rem;">🔄</span>
          <span>Switch Mode (${isWholesale ? 'Wholesale' : 'Retail'})</span>
        </div>
        <span style="color:#D4AF37; font-weight:800; font-size:1.2rem;">&rarr;</span>
      </div>

      <a href="https://wa.me/919025327860?text=Hi%20VFS%20Jewels%2C%20I%20need%20assistance%20with%20my%20account." target="_blank" rel="noopener" class="profile-menu-item" id="pHubWhatsApp" style="border:1.5px solid #059669 !important; background:rgba(5,150,105,0.08) !important; text-decoration:none !important; cursor:pointer;">
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:1.4rem;">💬</span>
          <span style="color:#059669 !important; font-weight:800 !important;">Official WhatsApp VIP Support</span>
        </div>
        <span style="color:#059669 !important; font-weight:800 !important; font-size:1.2rem !important;">&rarr;</span>
      </a>
    </div>
  `;

  const openWalletAction = (e) => {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    closeDrawer('profile', true);
    if (window.VFSGestures && typeof window.VFSGestures.onModalOpen === 'function') {
      window.history.replaceState({ vfsModal: 'walletModal', timestamp: Date.now() }, '', '#walletModal');
    }
    setTimeout(() => {
      if (typeof window.openWalletModalFunc === 'function') {
        window.openWalletModalFunc();
      } else {
        const modal = document.getElementById('walletModal');
        if (modal) {
          modal.style.display = 'flex';
          modal.classList.add('active');
          document.body.style.overflow = 'hidden';
        }
      }
    }, 60);
  };

  const walletBtn = $('#pHubOpenWallet');
  if (walletBtn) walletBtn.onclick = openWalletAction;

  const walletBanner = $('#pHubWalletBanner');
  if (walletBanner) walletBanner.onclick = openWalletAction;

  const wlBtn = $('#pHubWishlist');
  if (wlBtn) {
    wlBtn.onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      closeDrawer('profile', true);
      setTimeout(() => {
        openDrawer('wl');
      }, 60);
    };
  }

  const trackBtn = $('#pHubTracking');
  if (trackBtn) {
    trackBtn.onclick = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      closeDrawer('profile', true);
      if (window.VFSGestures && typeof window.VFSGestures.onModalOpen === 'function') {
        window.history.replaceState({ vfsModal: 'trackingOverlay', timestamp: Date.now() }, '', '#trackingOverlay');
      }
      setTimeout(() => {
        const trackingOverlay = document.getElementById('trackingOverlay');
        if (trackingOverlay) {
          trackingOverlay.classList.add('active');
          document.body.style.overflow = 'hidden';
        }
      }, 60);
    };
  }

  const openModeAction = (e) => {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    closeDrawer('profile', true);
    if (window.VFSGestures && typeof window.VFSGestures.onModalOpen === 'function') {
      window.history.replaceState({ vfsModal: 'welcomeModeModal', timestamp: Date.now() }, '', '#welcomeModeModal');
    }
    setTimeout(() => {
      if (typeof window.openWelcomeModeModal === 'function') {
        window.openWelcomeModeModal();
      } else if (typeof openWholesaleFunnel === 'function') {
        openWholesaleFunnel();
      }
    }, 60);
  };

  const modeBtn = $('#pHubSwitchMode');
  if (modeBtn) modeBtn.onclick = openModeAction;

  const userCard = $('#pHubUserCard');
  if (userCard) userCard.onclick = openModeAction;

  const waBtn = $('#pHubWhatsApp');
  if (waBtn) {
    waBtn.onclick = () => {
      closeDrawer('profile', true);
    };
  }
}

function openDrawer(type) {
  if (type === 'cart') {
    pruneCart();
    renderCart();
    $('#cartBG').classList.add('active');
    $('#cartDW').classList.add('active');
  } else if (type === 'profile') {
    renderProfileHub();
    const bg = $('#profileBG');
    const dw = $('#profileDW');
    if (bg) bg.classList.add('active');
    if (dw) dw.classList.add('active');
  } else {
    renderWishlist();
    $('#wlBG').classList.add('active');
    $('#wlDW').classList.add('active');
  }
  if (window.VFSGestures && typeof window.VFSGestures.onModalOpen === 'function') {
    window.VFSGestures.onModalOpen('drawer-' + type);
  }
  const guideBtn = $('#openGuideBtn') || document.querySelector('.floating-guide-btn');
  if (guideBtn) guideBtn.style.display = 'none';
  document.body.style.overflow = 'hidden';
}

function closeDrawer(type, skipHistory = false) {
  if (type === 'cart') {
    const bg = $('#cartBG');
    const dw = $('#cartDW');
    if (bg) bg.classList.remove('active');
    if (dw) dw.classList.remove('active');
  } else if (type === 'profile') {
    const bg = $('#profileBG');
    const dw = $('#profileDW');
    if (bg) bg.classList.remove('active');
    if (dw) dw.classList.remove('active');
  } else {
    const bg = $('#wlBG');
    const dw = $('#wlDW');
    if (bg) bg.classList.remove('active');
    if (dw) dw.classList.remove('active');
  }
  if (!skipHistory && window.VFSGestures && typeof window.VFSGestures.onModalClose === 'function') {
    window.VFSGestures.onModalClose('drawer-' + type);
  }
  const guideBtn = $('#openGuideBtn') || document.querySelector('.floating-guide-btn');
  if (guideBtn) guideBtn.style.display = '';
  document.body.style.overflow = '';
}

$('#openCart').addEventListener('click', () => openDrawer('cart'));
$('#closeCartDW').addEventListener('click', () => closeDrawer('cart'));
$('#cartBG').addEventListener('click', () => closeDrawer('cart'));

const openProfileBtn = $('#openProfileBtn');
if (openProfileBtn) openProfileBtn.addEventListener('click', () => openDrawer('profile'));
const closeProfileDW = $('#closeProfileDW');
if (closeProfileDW) closeProfileDW.addEventListener('click', () => closeDrawer('profile'));
const profileBG = $('#profileBG');
if (profileBG) profileBG.addEventListener('click', () => closeDrawer('profile'));

const openWLBtn = $('#openWL');
if (openWLBtn) openWLBtn.addEventListener('click', () => openDrawer('wl'));
const closeWLDWBtn = $('#closeWLDW');
if (closeWLDWBtn) closeWLDWBtn.addEventListener('click', () => closeDrawer('wl'));
const wlBGElem = $('#wlBG');
if (wlBGElem) wlBGElem.addEventListener('click', () => closeDrawer('wl'));

// ── Search ──
$('#openSearch').addEventListener('click', () => {
  $('#searchOL').classList.add('active');
  document.body.style.overflow = 'hidden';
  setTimeout(() => $('#searchInput').focus(), 100);
});

$('#closeSearch').addEventListener('click', () => {
  $('#searchOL').classList.remove('active');
  document.body.style.overflow = '';
});

$('#searchOL').addEventListener('click', (e) => {
  if (e.target === $('#searchOL')) {
    $('#searchOL').classList.remove('active');
    document.body.style.overflow = '';
  }
});

$('#searchInput').addEventListener('input', (e) => {
  const q = e.target.value.toLowerCase().trim();
  const results = $('#searchResults');
  if (!q) { results.innerHTML = ''; return; }

  const fullCatalog = getFullCatalog();
  const matches = fullCatalog.filter(p =>
    isProductVisible(p) && (
      p.name.toLowerCase().includes(q) ||
      p.cat.includes(q) ||
      p.meta.toLowerCase().includes(q)
    )
  );

  results.innerHTML = matches.length
    ? matches.map(p => `
        <div class="sr-item" data-sr="${p.id}">
          <img class="sr-img" src="${clOpt(p.img, 150)}" alt="${p.name}">
          <div class="sr-info"><h4>${p.name}</h4><span>${p.priceOnRequest ? 'Price on Request' : fmt(p.price)}</span></div>
        </div>`).join('')
    : '<div style="padding:16px;text-align:center;color:#999;font-size:1.3rem">No results found</div>';

  results.querySelectorAll('[data-sr]').forEach(el => {
    el.addEventListener('click', () => {
      const id = +el.dataset.sr;
      $('#searchOL').classList.remove('active');
      document.body.style.overflow = '';
      $('#searchInput').value = '';
      results.innerHTML = '';
      openPDP(id);
    });
  });
});

// ── Pincode ──
const openPinBtn = $('#openPin');
if (openPinBtn) {
  openPinBtn.addEventListener('click', () => {
    $('#pinModal').classList.add('active');
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('#pinInput').focus(), 100);
  });
}

const closePinBtn = $('#closePin');
if (closePinBtn) {
  closePinBtn.addEventListener('click', () => {
    $('#pinModal').classList.remove('active');
    document.body.style.overflow = '';
  });
}

const pinModalEl = $('#pinModal');
if (pinModalEl) {
  pinModalEl.addEventListener('click', (e) => {
    if (e.target === pinModalEl) {
      pinModalEl.classList.remove('active');
      document.body.style.overflow = '';
    }
  });
}

const checkPinBtn = $('#checkPin');
if (checkPinBtn) {
  checkPinBtn.addEventListener('click', () => {
    const val = $('#pinInput').value.trim();
    const res = $('#pinResult');
    if (!/^\d{6}$/.test(val)) {
      res.className = 'pin-result err';
      res.textContent = 'Please enter a valid 6-digit pincode';
      return;
    }
    // Simulate check
    const days = 2 + Math.floor(Math.random() * 4);
    res.className = 'pin-result ok';
    res.innerHTML = `✓ Delivery available! Estimated ${days}–${days + 2} business days.<br><span style="font-weight:700;color:var(--color-secondary)">Shipping: ₹90 (<₹5k) · ₹150 (₹5k–₹10k) · ₹180 (≥₹10k)</span>`;
  });
}


// ── Dynamic Checkout & Payments ──
let activeCheckoutOrder = null;

function openCheckout() {
  if (window.isPaymentsPaused && window.isPaymentsPaused()) {
    const pauseMsg = window.getPaymentPauseNotice ? window.getPaymentPauseNotice() : "We are temporarily pausing checkout & online payments for maintenance. We will resume taking orders shortly!";
    if (typeof toast === 'function') {
      toast("Online checkout & payments are temporarily paused ⏸️");
    }
    alert("⏸️ Store Notice:\n\n" + pauseMsg);
    return;
  }

  if (!cart.length) {
    toast('Your cart is empty! Add products first.');
    return;
  }
  
  if (shoppingMode === 'wholesale') {
    const fullCatalog = getFullCatalog();
    const subtotal = cart.reduce((sum, item) => {
      const p = fullCatalog.find(x => x.id === item.id);
      if (!p) return sum;
      const price = getCurrentProductPrice(p);
      return sum + (price * item.qty);
    }, 0);
    
    if (subtotal < 1000) {
      toast(`Wholesale MOQ is ₹1,000. Add ${fmt(1000 - subtotal)} more to proceed.`);
      return;
    }
  }
  
  closeDrawer('cart');
  
  // Show shipping form (step 1) and reset other steps
  $('#coStep1').style.display = 'block';
  $('#coStep2').style.display = 'none';
  $('#coStep3').style.display = 'none';
  $('#coForm').reset();
  
  // Open checkout modal
  $('#checkoutModal').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeCheckout() {
  $('#checkoutModal').classList.remove('active');
  document.body.style.overflow = '';

  // If they were on the success step, log them out of wholesale
  const coStep3 = $('#coStep3');
  if (coStep3 && coStep3.style.display === 'block' && shoppingMode === 'wholesale') {
    setTimeout(async () => {
      $('#coStep1').style.display = 'block';
      $('#coStep2').style.display = 'none';
      coStep3.style.display = 'none';
      
      wholesaleUnlocked = false;
      wholesaleUser = null;
      localStorage.removeItem('vfs_wholesale_user');
      localStorage.setItem('vfs_wholesale_unlocked', 'false');
      
      if (window.firebase) {
        try {
          await firebase.auth().signOut();
        } catch (e) {
          console.warn("Firebase signOut failed:", e);
        }
      }
      
      saveState();
      if (window.VFS_UPDATE_LOCK_UI) window.VFS_UPDATE_LOCK_UI();
      renderProducts(null);
    }, 400);
  }
}

const btnCo = $('#checkoutBtn');
if (btnCo) btnCo.addEventListener('click', openCheckout);
const closeCo = $('#closeCheckout');
if (closeCo) closeCo.addEventListener('click', closeCheckout);
const modalCo = $('#checkoutModal');
if (modalCo) {
  modalCo.addEventListener('click', (e) => {
    if (e.target === modalCo) closeCheckout();
  });
}
// Automatically check wallet balance and coupons when phone number is entered
async function checkWalletBalance() {
  const coPhoneEl = $('#coPhone');
  if (!coPhoneEl) return;
  const phoneVal = coPhoneEl.value.trim();
  const cleanPhone = phoneVal.replace(/\D/g, '').slice(-10);
  const walletContainer = $('#coWalletContainer');
  const walletBalanceSpan = $('#coWalletBalance');
  const walletCheckbox = $('#coUseWallet');
  if (!walletContainer || !walletBalanceSpan || !walletCheckbox) return;
  
  if (cleanPhone.length === 10) {
    try {
      const balance = await window.VFS_DB.getCustomerWalletBalance(cleanPhone);
      if (balance > 0) {
        walletBalanceSpan.textContent = fmt(balance);
        walletContainer.style.display = 'block';
      } else {
        walletContainer.style.display = 'none';
        walletCheckbox.checked = false;
      }
    } catch (err) {
      console.warn("Wallet check failed:", err);
      walletContainer.style.display = 'none';
      walletCheckbox.checked = false;
    }
  } else {
    walletContainer.style.display = 'none';
    walletCheckbox.checked = false;
  }
}

async function updateEligibleCoupons() {
  const coPhoneEl = $('#coPhone');
  if (!coPhoneEl) return;
  const phoneVal = coPhoneEl.value.trim();
  const cleanPhone = phoneVal.replace(/\D/g, '').slice(-10);
  const couponSelect = $('#coCouponSelect');
  if (!couponSelect) return;
  
  couponSelect.innerHTML = '<option value="">No Coupon Applied</option>';
  
  if (cleanPhone.length === 10) {
    // 1. Birthday coupon
    let bdayDateStr = localStorage.getItem(`vfs_birthday_phone_${cleanPhone}`);
    if (!bdayDateStr) {
      try {
        const doc = await window.VFS_DB.getBirthday(cleanPhone);
        if (doc && doc.birthday) {
          bdayDateStr = doc.birthday;
          localStorage.setItem(`vfs_birthday_phone_${cleanPhone}`, bdayDateStr);
        }
      } catch (err) {
        console.warn("Firestore birthday read error:", err);
      }
    }
    
    if (bdayDateStr) {
      const withinWindow = isWithinBirthdayWindow(bdayDateStr);
      if (withinWindow) {
        localStorage.setItem(`vfs_bday_coupon_unlocked_${cleanPhone}`, 'true');
      } else {
        localStorage.removeItem(`vfs_bday_coupon_unlocked_${cleanPhone}`);
      }
    }

    const bdayCoupon = localStorage.getItem(`vfs_bday_coupon_unlocked_${cleanPhone}`);
    const bdayUsed = localStorage.getItem(`vfs_bday_coupon_used_${cleanPhone}`);
    if (bdayCoupon === 'true' && bdayUsed !== 'true') {
      couponSelect.insertAdjacentHTML('beforeend', '<option value="BDAY3">Birthday Reward Code: BDAY3 (3% OFF)</option>');
    }
    
    // 2. Loyalty coupons based on lifetime purchases
    try {
      const orders = await window.VFS_DB.getOrders();
      // Only completed (paid) orders
      const completed = orders.filter(o => o.phone === cleanPhone && o.status === 'paid');
      const totalSpend = completed.reduce((sum, o) => sum + o.total, 0);
      
      if (totalSpend >= 100000) {
        couponSelect.insertAdjacentHTML('beforeend', '<option value="LOYAL100">Loyalty Tier 1: LOYAL100 (3% OFF)</option>');
      }
      
      const extraIntervals = Math.floor((totalSpend - 100000) / 50000);
      for (let i = 1; i <= extraIntervals; i++) {
        const code = `LOYAL${100 + i * 50}`;
        couponSelect.insertAdjacentHTML('beforeend', `<option value="${code}">Loyalty Tier ${i+1}: ${code} (3% OFF)</option>`);
      }
    } catch (err) {
      console.warn("Loyalty coupon lookup failed:", err);
    }
  }
}

function handlePhoneInput() {
  checkWalletBalance();
  updateEligibleCoupons();
}

$('#coPhone').addEventListener('input', handlePhoneInput);
$('#coPhone').addEventListener('change', handlePhoneInput);

// Checkout Step 1 Shipping form submission
$('#coForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const gstIN = $('#coGST').value.trim().toUpperCase();
  if (gstIN && gstIN.length !== 15) {
    toast('Please enter a valid 15-digit GSTIN (or leave it blank)');
    return;
  }

  const fullCatalog = getFullCatalog();

  // Verify MOQ & Stock per product
  for (const ci of cart) {
    const p = fullCatalog.find(x => x.id === ci.id);
    if (!p) continue;

    const minQty = (p && p.moq) ? parseInt(p.moq) : 1;
    if (ci.qty < minQty) {
      toast(`Checkout blocked: Minimum quantity for "${p.name}" is ${minQty} pcs.`);
      return;
    }

    const stock = window.VFS_STOCK_CACHE[ci.id];
    if (stock !== undefined && ci.qty > stock) {
      toast(`Checkout blocked: Only ${stock} pcs of "${p.name}" are available in stock.`);
      return;
    }
  }

  let subtotal = 0;
  
  // Resolve itemsList with stock before/after snapshots
  const stockPromises = cart.map(async (ci) => {
    const p = fullCatalog.find(x => x.id === ci.id);
    const unitPrice = getCurrentProductPrice(p);
    const sBefore = window.VFS_STOCK_CACHE[p.id] !== undefined ? window.VFS_STOCK_CACHE[p.id] : 5;
    const sAfter = Math.max(0, sBefore - ci.qty);
    subtotal += unitPrice * ci.qty;
    return { 
      id: p.id, 
      sku: p.sku || `SN-${String(p.id).padStart(4, '0')}`, 
      name: p.name, 
      price: unitPrice, 
      qty: ci.qty, 
      img: p.img || '', 
      cat: p.cat || '',
      stockBefore: sBefore,
      stockAfter: sAfter
    };
  });
  const itemsList = await Promise.all(stockPromises);
  
  // 3% GST is already included in product prices (Taxable = Subtotal * 100 / 103)
  const gstAmount = Math.round(subtotal * 3 / 103);
  // Dynamic delivery charges: till 5k - ₹90, 5k-10k - ₹150, 10k and above - ₹180 (₹0 for demo product or freeShipping)
  const isDemoCart = cart.some(ci => String(ci.id) === '999' || ci.id === 999 || String(ci.id) === '1' || ci.id === 1);
  const hasFreeShippingItem = itemsList.some(i => i.freeShipping || i.price === 1 || String(i.id) === '999');
  const shippingCost = (isDemoCart || hasFreeShippingItem) ? 0 : (subtotal >= 10000 ? 180 : subtotal >= 5000 ? 150 : 90);
  
  // Calculate Wholesale Advance Deduction if applicable
  let advanceDeduction = 0;
  if (shoppingMode === 'wholesale') {
    advanceDeduction = 1;
  }

  // Calculate Coupon Discount (3% of subtotal)
  let couponDiscount = 0;
  const couponSelect = $('#coCouponSelect');
  const couponCode = couponSelect ? couponSelect.value : '';
  if (couponCode) {
    couponDiscount = Math.round(subtotal * 0.03);
  }

  // Calculate WhatsApp Referral Discount (1% of subtotal)
  let waReferralDiscount = 0;
  if (localStorage.getItem('vfs_wa_referral') === 'true') {
    waReferralDiscount = Math.round(subtotal * 0.01);
  }

  // 3% GST is already included in subtotal, so customer is not charged extra GST
  let grandTotal = subtotal + shippingCost - advanceDeduction - couponDiscount - waReferralDiscount;
  
  // Calculate Wallet Discount
  let walletDiscount = 0;
  const phoneVal = $('#coPhone').value.trim();
  const cleanPhone = phoneVal.replace(/\D/g, '').slice(-10);
  
  const useWalletCheckbox = $('#coUseWallet');
  if (useWalletCheckbox && useWalletCheckbox.checked) {
    try {
      const balance = await window.VFS_DB.getCustomerWalletBalance(cleanPhone);
      walletDiscount = Math.min(balance, grandTotal);
      grandTotal -= walletDiscount;
    } catch (err) {
      console.warn("Deducting wallet credits failed:", err);
    }
  }
  
  grandTotal = Math.max(0, grandTotal);

  // Generate Custom Monthly Sequential Order ID (e.g. #J7001)
  let customOrderId = '';
  try {
    const allOrders = await window.VFS_DB.getOrders();
    const orderSeq = allOrders.length + 1;
    const now = new Date();
    const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    const monthName = months[now.getMonth()];
    const monthFirstLetter = monthName.charAt(0).toUpperCase();
    const monthNum = now.getMonth() + 1;
    const seqStr = String(orderSeq).padStart(3, '0');
    customOrderId = `#${monthFirstLetter}${monthNum}${seqStr}`;
  } catch (err) {
    console.error("Generating custom Order ID failed, falling back to random:", err);
    customOrderId = '#VF-' + Math.floor(1000 + Math.random() * 9000);
  }
  
  // Create Order Structure
  const newOrder = {
    id: customOrderId,
    date: new Date().toLocaleDateString('en-IN'),
    createdAt: Date.now(),
    name: $('#coName').value.trim(),
    phone: cleanPhone,
    uid: wholesaleUser ? wholesaleUser.uid : null,
    address: $('#coAddress').value.trim(),
    city: $('#coCity').value.trim(),
    pincode: $('#coPincode').value.trim(),
    carrier: $('#coCarrier').value,
    items: itemsList,
    subtotal: subtotal,
    shipping: shippingCost,
    gstAmount: gstAmount,
    gstNumber: gstIN,
    advanceAdjusted: advanceDeduction,
    couponCode: couponCode,
    couponDiscount: couponDiscount,
    waReferralDiscount: waReferralDiscount,
    walletDiscount: walletDiscount,
    total: grandTotal,
    status: 'unpaid', // unpaid/paid
    trackingId: ''
  };
  
  activeCheckoutOrder = newOrder;

  // Render Step 2 Payment details
  $('#coSumSubtotal').textContent = fmt(subtotal);
  $('#coSumGST').textContent = `₹${fmt(gstAmount)} (Included)`;
  $('#coSumShipping').textContent = fmt(shippingCost);
  
  if (walletDiscount > 0) {
    $('#coSumDiscountRow').style.display = 'flex';
    $('#coSumDiscount').textContent = `-${fmt(walletDiscount)}`;
  } else {
    $('#coSumDiscountRow').style.display = 'none';
  }
  
  if (couponDiscount > 0) {
    $('#coSumCouponRow').style.display = 'flex';
    $('#coSumCouponCode').textContent = couponCode;
    $('#coSumCouponAmount').textContent = `-${fmt(couponDiscount)}`;
  } else {
    $('#coSumCouponRow').style.display = 'none';
  }
  
  if (advanceDeduction > 0) {
    $('#coSumAdvanceRow').style.display = 'flex';
    $('#coSumAdvance').textContent = `-${fmt(advanceDeduction)}`;
  } else {
    $('#coSumAdvanceRow').style.display = 'none';
  }
  
  const waReferralAmt = newOrder.waReferralDiscount || 0;
  if (waReferralAmt > 0) {
    if ($('#coSumWaReferralRow')) $('#coSumWaReferralRow').style.display = 'flex';
    if ($('#coSumWaReferral')) $('#coSumWaReferral').textContent = `-${fmt(waReferralAmt)}`;
  } else {
    if ($('#coSumWaReferralRow')) $('#coSumWaReferralRow').style.display = 'none';
  }
  
  $('#coSumTotal').textContent = fmt(grandTotal);
  
  // Create UPI URI using real payment receiver details
  const upiURI = `upi://pay?pa=9025327860@paytm&pn=VFS%20Jewels&am=${grandTotal}&cu=INR&tn=Order%20${newOrder.id}`;

  // Use custom static QR code image uploaded by user
  $('#coQRWrapper').innerHTML = `<img src="https://res.cloudinary.com/cwx4zame/image/upload/v1783183761/a4hfmqgh7wxjuzucvutj.png" alt="UPI QR Code" style="width:180px;height:180px;display:block;margin:0 auto;object-fit:contain;">`;
  
  // Detect mobile intent pay drawer support
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const mobilePayEl = $('#coMobilePayBtn');
  if (isMobile) {
    mobilePayEl.style.display = 'flex';
    mobilePayEl.href = upiURI;
  } else {
    mobilePayEl.style.display = 'none';
  }

  // Display step 2
  $('#coStep1').style.display = 'none';
  $('#coStep2').style.display = 'block';
});

// Reusable function to finalize order, record payment, deduct stock, and show success screen
async function finalizeOrderAndProceed(paymentMethod, transactionId = '') {
  if (!activeCheckoutOrder) return;
  
  // Set payment details on order
  activeCheckoutOrder.status = (paymentMethod === 'Online' || paymentMethod === 'Wallet Credit' || paymentMethod === 'Wallet') ? 'paid' : 'unpaid';
  if (transactionId) {
    activeCheckoutOrder.razorpayPaymentId = transactionId;
  }
  
  try {
    // Save order via VFS_DB wrapper
    await window.VFS_DB.saveOrder(activeCheckoutOrder);
    
    // Deduct wallet balance if a discount was applied!
    if (activeCheckoutOrder.walletDiscount && activeCheckoutOrder.walletDiscount > 0) {
      const balance = await window.VFS_DB.getCustomerWalletBalance(activeCheckoutOrder.phone);
      const newBalance = Math.max(0, balance - activeCheckoutOrder.walletDiscount);
      await window.VFS_DB.saveWalletBalance(activeCheckoutOrder.phone, newBalance);
    }

    // Mark birthday coupon as used if applied
    if (activeCheckoutOrder.couponCode === 'BDAY3') {
      localStorage.setItem(`vfs_bday_coupon_used_${activeCheckoutOrder.phone}`, 'true');
      localStorage.removeItem(`vfs_bday_coupon_unlocked_${activeCheckoutOrder.phone}`);
    }

    // Deduct purchased items from stock ledger
    const stockPromises = activeCheckoutOrder.items.map(async (item) => {
      const currentStock = await window.VFS_DB.getProductStock(item.id);
      const newStock = Math.max(0, currentStock - item.qty);
      await window.VFS_DB.saveProductStock(item.id, newStock);
      window.VFS_STOCK_CACHE[item.id] = newStock;
    });
    await Promise.all(stockPromises);

    // If wholesale mode, increment ordersCount and natively lock user account for next order
    if (shoppingMode === 'wholesale' && wholesaleUser) {
      const updatedUser = {
        ...wholesaleUser,
        ordersCount: (wholesaleUser.ordersCount || 0) + 1,
        unlocked: false,
        paymentStatus: 'none'
      };
      
      if (window.VFS_CLOUD_ACTIVE && window.db) {
        try {
          const uid = updatedUser.uid || ('phone-' + updatedUser.phone);
          await window.db.collection('wholesale_users').doc(uid).set(updatedUser);
        } catch (e) {
          console.error("Firestore lock update on order placement failed:", e);
        }
      }
      
      const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
      if (updatedUser.uid) mockUsers[updatedUser.uid] = updatedUser;
      if (updatedUser.phone) mockUsers[updatedUser.phone] = updatedUser;
      localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));
      
      localStorage.setItem('vfs_wholesale_user', JSON.stringify(updatedUser));
      wholesaleUser = updatedUser;
      wholesaleUnlocked = false;
      saveState();
    }

    // Trigger local products view re-render to reflect OOS / Sold Out statuses
    renderProducts(currentFilter);

    // ── AUTO SEND WHATSAPP ORDER CONFIRMATION TO CUSTOMER ──
    let signedInvoiceUrl = '';
    let signedPhotoSlipUrl = '';
    try {
      const waResponse = await fetch('/api/send-order-whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(activeCheckoutOrder)
      });
      const waResult = await waResponse.json();
      if (waResult.success) {
        if (waResult.invoiceUrl) signedInvoiceUrl = waResult.invoiceUrl;
        if (waResult.photoSlipUrl) signedPhotoSlipUrl = waResult.photoSlipUrl;
        console.log('✅ WhatsApp order confirmation sent to customer:', waResult.message);
      } else {
        console.warn('⚠️ WhatsApp notification failed (order still placed):', waResult.error || waResult.details);
      }
    } catch (waErr) {
      console.warn('⚠️ WhatsApp notification skipped (network issue):', waErr.message);
    }

  } catch (err) {
    console.error("Order submission, wallet debit, or stock deduction failed:", err);
  }
  
  // Create Formatted WhatsApp Message
  let itemsSummaryText = "";
  activeCheckoutOrder.items.forEach((item, idx) => {
    itemsSummaryText += `${idx+1}. *${item.name}* x ${item.qty} - ₹${item.price * item.qty}\n`;
  });
  
  let waMessage = 
`🌸 *VFS JEWELLERY - NEW ORDER* 🌸
----------------------------------
*Order ID:* ${activeCheckoutOrder.id}
*Customer:* ${activeCheckoutOrder.name}
*Phone:* ${activeCheckoutOrder.phone}
*Address:* ${activeCheckoutOrder.address}, ${activeCheckoutOrder.city} - ${activeCheckoutOrder.pincode}
*Carrier Partner:* ${activeCheckoutOrder.carrier}\n`;

  if (activeCheckoutOrder.gstNumber) {
    waMessage += `*GSTIN:* ${activeCheckoutOrder.gstNumber}\n`;
  }

  waMessage += `----------------------------------
*Items Ordered:*
${itemsSummaryText}
----------------------------------
*Subtotal:* ₹${activeCheckoutOrder.subtotal}
*GST (3% Included):* ₹${activeCheckoutOrder.gstAmount}
*Delivery Fee:* ₹${activeCheckoutOrder.shipping}\n`;

  if (activeCheckoutOrder.walletDiscount && activeCheckoutOrder.walletDiscount > 0) {
    waMessage += `*Wallet Discount:* -₹${activeCheckoutOrder.walletDiscount}\n`;
  }
  
  if (activeCheckoutOrder.couponCode && activeCheckoutOrder.couponDiscount > 0) {
    waMessage += `*Coupon Discount (${activeCheckoutOrder.couponCode}):* -₹${activeCheckoutOrder.couponDiscount}\n`;
  }
  
  if (activeCheckoutOrder.advanceAdjusted && activeCheckoutOrder.advanceAdjusted > 0) {
    waMessage += `*Wholesale Advance Adjusted:* -₹${activeCheckoutOrder.advanceAdjusted}\n`;
  }

  if (activeCheckoutOrder.waReferralDiscount && activeCheckoutOrder.waReferralDiscount > 0) {
    waMessage += `*WhatsApp Referral Discount (1%):* -₹${activeCheckoutOrder.waReferralDiscount}\n`;
  }
  
  waMessage += `*Grand Total:* *₹${activeCheckoutOrder.total}*\n`;
  
  if (paymentMethod === 'Online') {
    waMessage += `*Payment Method:* Razorpay Online (Paid ✅)\n*Payment ID:* ${transactionId}\n`;
    waMessage += `----------------------------------\n_Verify my payment in your dashboard._`;
  } else {
    waMessage += `*Payment Method:* UPI Transfer (Manual)\n`;
    waMessage += `----------------------------------\n_I have attached my UPI Transaction Screenshot below to verify payment._`;
  }

  const waLink = `https://wa.me/919025327860?text=${encodeURIComponent(waMessage)}`;
  window.open(waLink, '_blank');
  
  // Populate Order Success Step UI elements
  $('#successOrderId').textContent = activeCheckoutOrder.id;
  $('#successOrderTotal').textContent = fmt(activeCheckoutOrder.total);

  const statusEl = $('#successStatus');
  const statusLabelEl = $('#successStatusLabel');
  const instrEl = $('#successInstructions');
  const successWaBtn = $('#successWaBtn');

  if (paymentMethod === 'Online') {
    if (statusEl) {
      statusEl.textContent = 'PAID (Razorpay Online)';
      statusEl.style.color = '#27ae60'; // Green color for Paid
    }
    if (statusLabelEl) {
      statusLabelEl.textContent = 'Amount Paid:';
    }
    if (instrEl) {
      instrEl.textContent = 'Your payment has been successfully captured. We have opened WhatsApp to share your order details.';
    }
    if (successWaBtn) {
      successWaBtn.textContent = 'Open WhatsApp to Share Order';
    }
  } else {
    if (statusEl) {
      statusEl.textContent = 'Awaiting Payment Verification';
      statusEl.style.color = '#f39c12'; // Orange color for Awaiting
    }
    if (statusLabelEl) {
      statusLabelEl.textContent = 'Amount to Verify:';
    }
    if (instrEl) {
      instrEl.textContent = 'We have opened WhatsApp to let you send your payment screenshot. If WhatsApp did not open, tap the button below:';
    }
    if (successWaBtn) {
      successWaBtn.textContent = 'Open WhatsApp to Confirm';
    }
  }

  // Show Success step
  $('#coStep2').style.display = 'none';
  $('#coStep3').style.display = 'block';

  // Store order ID clean
  const orderIdClean = (activeCheckoutOrder.id || 'VF-0000').replace('#', '');

  // 1. WhatsApp Bot Request Button ("Get Invoice & Photo Slip on WhatsApp")
  const waBotBtn = $('#btnRequestWaBotInvoice');
  if (waBotBtn) {
    const newWaBotBtn = waBotBtn.cloneNode(true);
    waBotBtn.parentNode.replaceChild(newWaBotBtn, waBotBtn);
    newWaBotBtn.addEventListener('click', () => {
      const text = `Hi VFS Jewels! I just placed Order #${orderIdClean}. Please send me my official Invoice & Product Photo Slip.`;
      const url = `https://wa.me/919025327860?text=${encodeURIComponent(text)}`;
      window.open(url, '_blank');
    });
  }

  // 2. Photo Slip Download Button
  const photoSlipBtn = $('#btnDownloadPhotoSlip');
  const orderPhoneQuery = encodeURIComponent(String(activeCheckoutOrder.phone || '').replace(/\D/g, '').slice(-10));
  if (photoSlipBtn) {
    const newPhotoSlipBtn = photoSlipBtn.cloneNode(true);
    photoSlipBtn.parentNode.replaceChild(newPhotoSlipBtn, photoSlipBtn);
    newPhotoSlipBtn.addEventListener('click', () => {
      window.open(signedPhotoSlipUrl || `/api/photo-slip?id=${encodeURIComponent(orderIdClean)}&phone=${orderPhoneQuery}`, '_blank');
    });
  }

  // 3. Tax Invoice Download button
  const pdfBtn = $('#successPdfBtn');
  if (pdfBtn) {
    const newPdfBtn = pdfBtn.cloneNode(true);
    pdfBtn.parentNode.replaceChild(newPdfBtn, pdfBtn);
    newPdfBtn.addEventListener('click', () => {
      window.open(signedInvoiceUrl || `/api/invoice?id=${encodeURIComponent(orderIdClean)}&phone=${orderPhoneQuery}`, '_blank');
    });
  }

  // Reset cart
  cart = [];
  saveState();
  updateCounts();
  toast(paymentMethod === 'Online' ? 'Payment successful! Redirecting to WhatsApp 🌸' : 'Order placed! Opening WhatsApp to send payment screenshot 🌸');
}

// Confirm and Order via manual UPI
$('#coConfirmBtn').addEventListener('click', async () => {
  if (!activeCheckoutOrder) return;
  
  const submitBtn = $('#coConfirmBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Placing Order...';
  
  try {
    await finalizeOrderAndProceed('Manual');
  } catch (err) {
    console.error("Order submission failed:", err);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirm & Place Order on WhatsApp';
  }
});

// Helper to dynamically load Razorpay SDK if not already loaded
function loadRazorpayScript() {
  return new Promise((resolve) => {
    if (typeof window.Razorpay !== 'undefined') {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

// Secure Razorpay Online Payment Flow
// Secure Razorpay Online Payment Flow
$('#coRazorpayBtn').addEventListener('click', async () => {
  if (window.isPaymentsPaused && window.isPaymentsPaused()) {
    alert("Online payments are currently paused for maintenance.");
    return;
  }

  if (!activeCheckoutOrder) return;
  
  const payBtn = $('#coRazorpayBtn');
  payBtn.disabled = true;
  const originalText = payBtn.innerHTML;

  // ── Handling 100% Wallet Credit Paid Orders (Grand Total = ₹0) ──
  if (Number(activeCheckoutOrder.total || 0) <= 0) {
    payBtn.innerHTML = '<span style="font-size:1.1rem;">Processing Wallet Payment...</span>';
    try {
      const usedWallet = Number(activeCheckoutOrder.walletDiscount || 0);
      if (usedWallet > 0 && activeCheckoutOrder.phone && window.VFS_DB && window.VFS_DB.getCustomerWalletBalance) {
        const currentBal = await window.VFS_DB.getCustomerWalletBalance(activeCheckoutOrder.phone);
        const remainingBal = Math.max(0, currentBal - usedWallet);
        await window.VFS_DB.saveWalletBalance(activeCheckoutOrder.phone, remainingBal);
      }
      if (typeof toast === 'function') toast("Paid via Wallet Credit! 👛");
      await finalizeOrderAndProceed('Wallet Credit', 'WAL_' + Date.now());
      return;
    } catch(wErr) {
      console.error("Wallet checkout error:", wErr);
      alert("Failed to process wallet payment: " + wErr.message);
      payBtn.disabled = false;
      payBtn.innerHTML = originalText;
      return;
    }
  }

  payBtn.innerHTML = '<span style="font-size:1.1rem;">Initializing Secure Payment...</span>';

  try {
    // Dynamically load Razorpay SDK if blocked or delayed
    const scriptLoaded = await loadRazorpayScript();
    if (!scriptLoaded || typeof window.Razorpay === 'undefined') {
      alert("Failed to load Razorpay Secure Payment SDK. Please ensure you are not using an ad-blocker or brave shields blocking payment domains.");
      payBtn.disabled = false;
      payBtn.innerHTML = originalText;
      return;
    }

    const configKeyId = window.VFS_CONFIG?.razorpay?.keyId;

    // 1. Fetch Razorpay Order ID from Vercel Serverless backend
    const createRes = await fetch('/api/create-razorpay-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: activeCheckoutOrder.total,
        receipt: `order_${activeCheckoutOrder.id}`
      })
    });

    if (!createRes.ok) {
      const errData = await createRes.json();
      throw new Error(errData.error || 'Failed to initiate Razorpay transaction');
    }

    const rzpOrder = await createRes.json();
    const finalKeyId = rzpOrder.keyId || configKeyId;

    if (!finalKeyId || finalKeyId.startsWith("YOUR_")) {
      alert("Razorpay is not fully configured yet. Please configure the Key ID in vfs-config.json or as RAZORPAY_KEY_ID in Vercel environment variables.");
      payBtn.disabled = false;
      payBtn.innerHTML = originalText;
      return;
    }

    // 2. Configure checkout overlay options
    const options = {
      key: finalKeyId,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
      name: "VFS Jewels",
      description: `Order ID: ${activeCheckoutOrder.id}`,
      order_id: rzpOrder.id,
      handler: async function (response) {
        payBtn.innerHTML = '<span style="font-size:1.1rem;">Verifying Payment...</span>';
        try {
          // 3. Verify Razorpay signature securely via serverless backend
          const verifyRes = await fetch('/api/verify-razorpay-payment', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature
            })
          });

          if (!verifyRes.ok) {
            const verifyErr = await verifyRes.json();
            throw new Error(verifyErr.error || 'Payment signature verification failed');
          }

          const verifyData = await verifyRes.json();
          if (verifyData.verified) {
            payBtn.innerHTML = '<span style="font-size:1.1rem;">Placing Order...</span>';
            await finalizeOrderAndProceed('Online', response.razorpay_payment_id);
          } else {
            alert("Payment signature mismatch. Please contact support.");
          }
        } catch (e) {
          console.error("Signature verification error:", e);
          alert("Error verifying payment signature: " + e.message);
        } finally {
          payBtn.disabled = false;
          payBtn.innerHTML = originalText;
        }
      },
      prefill: {
        name: activeCheckoutOrder.name,
        contact: activeCheckoutOrder.phone
      },
      theme: {
        color: "#D4AF37" // matches gold styling of VFS Jewels
      },
      modal: {
        ondismiss: function () {
          payBtn.disabled = false;
          payBtn.innerHTML = originalText;
        }
      }
    };

    const rzp = new Razorpay(options);
    rzp.open();

  } catch (err) {
    console.error("Razorpay payment initiation failed:", err);
    alert("Payment setup error: " + err.message);
    payBtn.disabled = false;
    payBtn.innerHTML = originalText;
  }
});

// ── Newsletter ──
const nlForm = $('#nlForm');
if (nlForm) {
  nlForm.addEventListener('submit', (e) => {
    e.preventDefault();
    toast('Subscribed! Welcome to VFS Circle ✉️');
    e.target.reset();
  });
}

// ── Keyboard: Escape closes overlays ──
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('#searchOL').classList.remove('active');
    $('#pinModal').classList.remove('active');
    closePDP();
    closeStoreLocator();
    closeGuideModal();
    closeDrawer('cart');
    closeDrawer('wl');
  }
});

// ── PDP Overlay Logic ──
let currentPdpScrollListener = null;

function openPDP(id) {
  window.currentPdpProductId = id;
  const p = getFullCatalog().find(x => x.id === id);
  if (!p) return;

  const minQty = p.moq ? parseInt(p.moq) : 1;
  const overlay = $('#pdpOverlay');
  if (currentPdpScrollListener) {
    overlay.removeEventListener('scroll', currentPdpScrollListener);
  }
  
  // 1. Image Gallery
  const mainImgContainer = $('#pdpMainImg');
  
  // Resolve image list
  let images = [];
  if (p.imgs && Array.isArray(p.imgs)) {
    images = p.imgs;
  } else if (p.img) {
    images = [p.img];
  } else {
    images = ['assets/hero_banner.webp'];
  }
  
  // Render scrollable images slider
  mainImgContainer.innerHTML = `
    <div class="pdp-images-slider" style="display:flex; overflow-x:auto; scroll-snap-type:x mandatory; width:100%; height:100%; scrollbar-width:none; -ms-overflow-style:none;">
      ${images.map((imgSrc, idx) => `
        <img src="${window.clOpt(imgSrc, 800)}" onerror="this.onerror=null;this.src='https://res.cloudinary.com/cwx4zame/image/upload/f_auto,q_auto,w_800/v1783178917/whbmflasdurxiag7au7t.jpg';" alt="${p.name} - Image ${idx+1}" style="flex:0 0 100%; width:100%; height:100%; object-fit:contain; scroll-snap-align:start; background:#fff;">
      `).join('')}
    </div>
  `;

  mainImgContainer.onclick = () => {
    const sliderEl = mainImgContainer.querySelector('.pdp-images-slider');
    if (sliderEl && window.VFS_OPEN_IMAGE_ZOOM) {
      const idx = Math.round(sliderEl.scrollLeft / sliderEl.clientWidth);
      const activeImg = sliderEl.querySelectorAll('img')[idx];
      if (activeImg) {
        window.VFS_OPEN_IMAGE_ZOOM(activeImg.src);
      }
    }
  };
  mainImgContainer.style.cursor = 'zoom-in';

  const thumbsContainer = $('#pdpThumbs');
  if (images.length > 1) {
    thumbsContainer.style.display = 'flex';
    thumbsContainer.innerHTML = images.map((imgSrc, idx) => `
      <div class="pdp-thumb ${idx === 0 ? 'active' : ''}" data-idx="${idx}">
        <img src="${imgSrc}" alt="${p.name} - Angle ${idx + 1}" style="object-fit:contain; background:#fff;">
      </div>
    `).join('');
  } else {
    thumbsContainer.style.display = 'none';
    thumbsContainer.innerHTML = '';
  }

  const slider = mainImgContainer.querySelector('.pdp-images-slider');
  thumbsContainer.querySelectorAll('.pdp-thumb').forEach(thumb => {
    thumb.addEventListener('click', () => {
      thumbsContainer.querySelectorAll('.pdp-thumb').forEach(t => t.classList.remove('active'));
      thumb.classList.add('active');
      const idx = +thumb.dataset.idx;
      slider.scrollTo({ left: slider.clientWidth * idx, behavior: 'smooth' });
    });
  });
  
  slider.addEventListener('scroll', () => {
    const idx = Math.round(slider.scrollLeft / slider.clientWidth);
    thumbsContainer.querySelectorAll('.pdp-thumb').forEach((t, i) => {
      t.classList.toggle('active', i === idx);
    });
  });

  // 2. Details Info
  const isWL = wishlist.includes(p.id);
  const infoContainer = $('#pdpInfo');
  
  const catLabel = p.cat ? p.cat.charAt(0).toUpperCase() + p.cat.slice(1) : 'Jewellery';
  const sku = `ZU1-${p.id}`;
  
  let priceHtml = '';
  let qtyCartHtml = '';
  
  const wsUnlockedNow = (typeof wholesaleUnlocked !== 'undefined' && wholesaleUnlocked) || localStorage.getItem('vfs_wholesale_unlocked') === 'true';
  const wsPrice = getWholesalePrice(p);
  const retailMrp = p.mrp || Math.round(wsPrice * 2.5);
  const offPct = pct(wsPrice, retailMrp);
  
  priceHtml = wsUnlockedNow
    ? `
    <span class="pdp-price-now" style="color:var(--color-primary); font-weight:800; font-size:1.8rem;">${fmt(wsPrice)} <span style="font-size:1.1rem;font-weight:400;color:#888;">(Wholesale Price)</span></span>
    <span class="pdp-price-was">${fmt(retailMrp)}</span>
    <span class="pdp-price-off">${offPct}% OFF</span>
  `
    : `
    <span class="pdp-price-now" style="color:var(--color-secondary); font-weight:800; font-size:1.6rem;">🔒 Login &amp; Unlock Wholesale Rate</span>
    <span class="pdp-price-was">MRP ${fmt(retailMrp)}</span>
  `;
  
  qtyCartHtml = `
    <div class="pdp-qty-selector">
      <button id="pdpQtyDec" class="pdp-qty-btn">−</button>
      <input type="number" id="pdpQtyInput" class="pdp-qty-input" value="${minQty}" min="${minQty}" readonly>
      <button id="pdpQtyInc" class="pdp-qty-btn">+</button>
    </div>
    <button class="pdp-btn-add-new" id="pdpBtnAdd" data-id="${p.id}">
      ADD TO CART
    </button>
  `;

  const isOutOfStock = getStockForProduct(p) <= 0;
  if (isOutOfStock) {
    const btnText = `OUT OF STOCK`;

    qtyCartHtml = `
      <button class="pdp-btn-add-new" disabled style="width: 100%; background: #555; border-color: #555; color: #ccc; cursor: not-allowed; font-weight: 800; font-size: 1.3rem; padding: 16px;">
        ${btnText}
      </button>
    `;
  }

  infoContainer.innerHTML = `
    <h1 class="pdp-title">${p.name} ( ${sku} )</h1>
    
    <div class="pdp-price-box">
      ${priceHtml}
    </div>
    
    <div class="pdp-swipe-helper">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m17 7 5 5-5 5M7 7l-5 5 5 5M2 12h20"/></svg>
      <span>Swipe to see more products</span>
    </div>
    
    <div class="pdp-qty-cart-row">
      ${qtyCartHtml}
    </div>
    
    <div class="pdp-wishlist-row">
      <button class="pdp-btn-wish-text ${isWL ? 'active' : ''}" id="pdpBtnWish" data-id="${p.id}">
        <svg class="pdp-wish-icon" viewBox="0 0 24 24" fill="${isWL ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/></svg>
        <span id="pdpWishText">${isWL ? 'Added to wishlist' : 'Add to wishlist'}</span>
      </button>
    </div>
    
    <hr class="pdp-divider">
    
    <div class="pdp-metadata-block">
      <div class="pdp-meta-item"><strong>SKU:</strong> <span class="pdp-meta-val">${sku}</span></div>
      <div class="pdp-meta-item"><strong>Categories:</strong> <span class="pdp-meta-val">${catLabel}, VFS Jewellery</span></div>
    </div>
    
    <div class="pdp-share-block">
      <strong>Share:</strong>
      <div class="pdp-share-links" id="pdpShareLinks">
        <!-- Dynamically filled with hrefs -->
      </div>
    </div>
    
    <p class="pdp-desc" style="margin-top: 24px;">
      Upgrade your styling with this premium handcrafted VFS creation. Featuring a brilliant A++ Austrian CZ crystal centerpiece that captures light like real diamonds. Built with hypoallergenic, nickel-free brass alloy and finished with an anti-tarnish protective shield.
    </p>
    

    <div class="pdp-delivery" style="margin-top: 20px;">
      <h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z"/><circle cx="12" cy="10" r="3"/></svg>Delivery Availability Check</h4>
      <div class="pdp-delivery-checker">
        <input type="text" placeholder="Enter Pincode" id="pdpPinInput" maxlength="6">
        <button id="pdpPinCheck">Check</button>
      </div>
      <div id="pdpPinResult" class="pdp-pin-result"></div>
    </div>
  `;

  // Attach action event listeners
  const qtyInput = $('#pdpQtyInput');
  const btnDec = $('#pdpQtyDec');
  const btnInc = $('#pdpQtyInc');
  
  if (qtyInput && btnDec && btnInc) {
    btnDec.addEventListener('click', () => {
      let currentVal = parseInt(qtyInput.value) || minQty;
      if (currentVal > minQty) {
        qtyInput.value = currentVal - 1;
      }
    });
    
    btnInc.addEventListener('click', () => {
      let currentVal = parseInt(qtyInput.value) || minQty;
      if (stock !== undefined && currentVal >= stock) {
        toast(`Only ${stock} pcs available in stock.`);
        return;
      }
      qtyInput.value = currentVal + 1;
    });
  }

  const btnAdd = $('#pdpBtnAdd');
  if (btnAdd) {
    btnAdd.addEventListener('click', () => {
      const qty = qtyInput ? (parseInt(qtyInput.value) || 1) : 1;
      addToCart(p.id, qty);
    });
  }

  const pdpUnlockTrigger = $('#pdpUnlockTrigger');
  if (pdpUnlockTrigger) {
    pdpUnlockTrigger.addEventListener('click', () => {
      // Close overlay
      $('#pdpOverlay').classList.remove('active');
      document.body.style.overflow = '';
      if (window.VFS_OPEN_UNLOCK_MODAL) {
        window.VFS_OPEN_UNLOCK_MODAL();
      }
    });
  }

  const btnWish = $('#pdpBtnWish');
  const wishTextSpan = $('#pdpWishText');
  if (btnWish) {
    btnWish.addEventListener('click', () => {
      if (wishlist.includes(p.id)) {
        wishlist = wishlist.filter(x => x !== p.id);
        btnWish.classList.remove('active');
        const svg = btnWish.querySelector('svg');
        if (svg) svg.setAttribute('fill', 'none');
        if (wishTextSpan) wishTextSpan.textContent = 'Add to wishlist';
        toast('Removed from wishlist');
      } else {
        wishlist.push(p.id);
        btnWish.classList.add('active');
        const svg = btnWish.querySelector('svg');
        if (svg) svg.setAttribute('fill', 'currentColor');
        if (wishTextSpan) wishTextSpan.textContent = 'Added to wishlist';
        toast('Added to wishlist ♡');
      }
      saveState();
      updateCounts();
      renderProducts(currentFilter);
    });
  }

  const pdpPinCheck = $('#pdpPinCheck');
  if (pdpPinCheck) {
    pdpPinCheck.addEventListener('click', () => {
      const pinInput = $('#pdpPinInput');
      const val = pinInput ? pinInput.value.trim() : '';
      const res = $('#pdpPinResult');
      if (!res) return;
      if (!/^\d{6}$/.test(val)) {
        res.className = 'pdp-pin-result err';
        res.textContent = 'Please enter a valid 6-digit pincode';
        return;
      }
      const days = 2 + Math.floor(Math.random() * 4);
      res.className = 'pdp-pin-result ok';
      res.innerHTML = `✓ Delivery available! Estimated ${days}–${days + 2} business days.`;
    });
  }

  // Setup Social Sharing links dynamically
  (function setupSharing() {
    const shareUrl = window.location.origin + window.location.pathname + '#product/' + p.id;
    const shareTitle = `${p.name} (SKU: ${sku})`;
    const shareImgUrl = window.location.origin + '/' + p.img;
    
    const instaLink = `https://www.instagram.com/vfs_jewels/`;
    const waLink = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareTitle + ' - ' + shareUrl)}`;
    const fbLink = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
    const twitterLink = `https://twitter.com/intent/tweet?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareTitle)}`;
    const pinLink = `https://pinterest.com/pin/create/button/?url=${encodeURIComponent(shareUrl)}&media=${encodeURIComponent(shareImgUrl)}&description=${encodeURIComponent(shareTitle)}`;
    const liLink = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`;
    const tgLink = `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareTitle)}`;

    $('#pdpShareLinks').innerHTML = `
      <a href="${waLink}" class="share-icon share-whatsapp" title="Share on WhatsApp" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L0 24l6.335-1.662c1.746.953 3.71 1.458 5.704 1.46h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
      </a>
      <a href="${instaLink}" class="share-icon share-instagram" title="Follow & Share on Instagram" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect width="20" height="20" x="2" y="2" rx="5"/><circle cx="12" cy="12" r="5"/><path d="M17.5 6.5h.01"/></svg>
      </a>
      <a href="${fbLink}" class="share-icon share-facebook" title="Share on Facebook" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
      </a>
      <a href="${twitterLink}" class="share-icon share-twitter" title="Share on X (Twitter)" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
      </a>
      <a href="${pinLink}" class="share-icon share-pinterest" title="Share on Pinterest" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.017 0C5.396 0 .029 5.367.029 11.987c0 5.079 3.158 9.417 7.618 11.162-.105-.948-.199-2.403.041-3.439.219-.937 1.406-5.957 1.406-5.957s-.359-.72-.359-1.781c0-1.663.967-2.907 2.17-2.907 1.025 0 1.52.771 1.52 1.691 0 1.031-.655 2.572-.994 4.002-.285 1.195.592 2.171 1.769 2.171 2.124 0 3.758-2.242 3.758-5.479 0-2.861-2.062-4.86-5.005-4.86-3.411 0-5.413 2.561-5.413 5.199 0 1.03.398 2.13.893 2.73.1.12.11.23.07.38l-.361 1.47a.28.28 0 0 1-.399.17c-1.395-.65-2.268-2.69-2.268-4.329 0-3.52 2.561-6.757 7.382-6.757 3.87 0 6.878 2.757 6.878 6.444 0 3.843-2.42 6.937-5.78 6.937-1.128 0-2.19-.586-2.553-1.282 0 0-.558 2.122-.693 2.647-.254.981-.944 2.21-1.408 2.962 1.122.33 2.309.509 3.538.509 6.62 0 11.988-5.367 11.988-11.987C24.006 5.367 18.637 0 12.017 0z"/></svg>
      </a>
      <a href="${liLink}" class="share-icon share-linkedin" title="Share on LinkedIn" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
      </a>
      <a href="${tgLink}" class="share-icon share-telegram" title="Share on Telegram" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.161c-.18.717-.962 4.084-1.362 5.75-.168.706-.525.943-.775.966-.55.051-1.07-.312-1.602-.662-.832-.546-1.301-.884-2.113-1.42-.938-.617-.33-1.025.205-1.58.14-.145 2.569-2.355 2.616-2.559.006-.025.01-.12-.047-.171-.059-.051-.144-.035-.207-.021-.09.02-1.517.962-4.283 2.831-.405.278-.772.414-1.102.406-.364-.008-1.062-.206-1.582-.375-.638-.207-1.144-.317-1.1-.67.023-.184.275-.373.755-.568 2.955-1.285 4.925-2.134 5.91-2.547 2.812-1.173 3.397-1.377 3.778-1.384.084-.002.273.019.395.12.103.085.132.203.143.29-.001.059-.012.222-.023.327z"/></svg>
      </a>
    `;
  })();

  // 3. Related Products Tinder Swiper suggestions
  let swipeCount = 0;
  let hasRightSwiped = false;
  let tinderDeckIndex = 0;
  let swiperCategory = p.cat;

  function createTinderCardDOM(product, isTop) {
    const card = document.createElement('div');
    card.className = 'tinder-card';
    card.dataset.id = product.id;
    card.style.zIndex = isTop ? '10' : String(5 - product.id % 3);
    if (!isTop) {
      card.style.transform = `scale(0.95) translateY(10px)`;
      card.style.pointerEvents = 'none';
    }

    const isDiscounted = product.mrp && product.mrp > product.price;
    const off = isDiscounted ? pct(product.price, product.mrp) : 0;
    const stockVal = window.VFS_STOCK_CACHE[product.id];
    const isOOS = (stockVal !== undefined && stockVal <= 0);

    card.innerHTML = `
      ${isOOS ? `<div style="position:absolute;top:14px;left:14px;background:#e74c3c;color:#fff;font-weight:800;padding:6px 14px;border-radius:6px;font-size:1.15rem;z-index:15;box-shadow:0 2px 8px rgba(0,0,0,0.3);letter-spacing:0.5px;">OUT OF STOCK</div>` : ''}
      <div class="tinder-badge dislike">NOPE</div>
      <div class="tinder-badge like">LIKE</div>
      <div class="tinder-img-box">
        <img src="${clOpt(product.img, 450)}" alt="${product.name}">
      </div>
      <div class="tinder-card-info">
        <div>
          <div class="tinder-meta">${product.meta}</div>
          <div class="tinder-name">${product.name}</div>
        </div>
        <div class="tinder-bottom-row">
          <div class="tinder-price">
            ${product.priceOnRequest ? `
              <span style="font-size: 1.25rem; font-weight:700; color:var(--color-secondary);">Price on Request</span>
            ` : `
              ${fmt(product.price)}
              ${isDiscounted ? `<span class="tinder-mrp">${fmt(product.mrp)}</span>` : ''}
            `}
          </div>
          <div style="font-size: 1.15rem; color: #ffb214; font-weight:700;">★ ${product.rating}</div>
        </div>
      </div>
    `;

    // Click navigation (if drag was small, open that product page)
    let startX = 0, startY = 0;
    card.addEventListener('mousedown', (e) => { startX = e.clientX; startY = e.clientY; });
    card.addEventListener('touchstart', (e) => { startX = e.touches[0].clientX; startY = e.touches[0].clientY; });
    card.addEventListener('click', (e) => {
      const dx = Math.abs(e.clientX - startX);
      const dy = Math.abs(e.clientY - startY);
      if (dx < 8 && dy < 8) {
        openPDP(product.id);
        overlay.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    return card;
  }

  function initTinderSwiper() {
    const stack = $('#tinderCardStack');
    if (!stack) return;
    stack.innerHTML = "";

    const fullCatalog = getFullCatalog();
    const deckProducts = fullCatalog.filter(x => {
      if (x.cat !== swiperCategory || x.id === p.id) return false;
      const cachedS = window.VFS_STOCK_CACHE[x.id] !== undefined
        ? window.VFS_STOCK_CACHE[x.id]
        : window.VFS_STOCK_CACHE[String(x.id)];
      const stockVal = (cachedS !== undefined && cachedS !== null)
        ? Number(cachedS)
        : (x.stock !== undefined ? Number(x.stock) : 99);
      if (stockVal <= 0) return false;
      return true;
    });

    if (deckProducts.length === 0) {
      stack.innerHTML = `
        <div class="tinder-card" style="display:flex;align-items:center;justify-content:center;padding:20px;text-align:center;pointer-events:none;transform:none;box-shadow:none;border:1px dashed #ccc;">
          <div>
            <div style="font-size:3rem;margin-bottom:12px;">🌟</div>
            <h4 style="font-size:1.5rem;font-weight:700;">All Items Viewed!</h4>
            <p style="font-size:1.2rem;color:#777;margin-top:6px;">Select a category below to browse.</p>
          </div>
        </div>
      `;
      return;
    }

    if (tinderDeckIndex >= deckProducts.length) {
      tinderDeckIndex = 0;
    }

    const cardsToLoad = Math.min(deckProducts.length, 3);
    for (let i = cardsToLoad - 1; i >= 0; i--) {
      const prodIdx = (tinderDeckIndex + i) % deckProducts.length;
      const product = deckProducts[prodIdx];
      const cardEl = createTinderCardDOM(product, i === 0);
      stack.appendChild(cardEl);
    }

    setupTopCardGesture();
  }

  function setupTopCardGesture() {
    const stack = $('#tinderCardStack');
    const cards = stack.querySelectorAll('.tinder-card');
    if (!cards.length) return;

    const topCard = cards[cards.length - 1];
    topCard.style.pointerEvents = 'auto';

    let startX = 0, startY = 0;
    let currentX = 0, currentY = 0;
    let dragging = false;

    const likeBadge = topCard.querySelector('.tinder-badge.like');
    const dislikeBadge = topCard.querySelector('.tinder-badge.dislike');

    const startDrag = (clientX, clientY) => {
      dragging = true;
      startX = clientX;
      startY = clientY;
      topCard.style.transition = 'none';
    };

    const moveDrag = (clientX, clientY) => {
      if (!dragging) return;
      currentX = clientX - startX;
      currentY = clientY - startY;

      const rotate = currentX / 15;
      topCard.style.transform = `translate(${currentX}px, ${currentY}px) rotate(${rotate}deg)`;

      if (currentX > 20) {
        likeBadge.style.opacity = Math.min((currentX - 20) / 80, 1);
        dislikeBadge.style.opacity = 0;
      } else if (currentX < -20) {
        dislikeBadge.style.opacity = Math.min((-currentX - 20) / 80, 1);
        likeBadge.style.opacity = 0;
      } else {
        likeBadge.style.opacity = 0;
        dislikeBadge.style.opacity = 0;
      }
    };

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;

      topCard.style.transition = 'transform 0.25s ease-out, opacity 0.25s ease-out';

      if (currentX > 100) {
        executeSwipe(true);
      } else if (currentX < -100) {
        executeSwipe(false);
      } else {
        topCard.style.transform = '';
        likeBadge.style.opacity = 0;
        dislikeBadge.style.opacity = 0;
      }
      currentX = 0;
      currentY = 0;
    };

    window.executeSwipe = (isLike) => {
      const stack = $('#tinderCardStack');
      if (!stack) return;
      const cards = stack.querySelectorAll('.tinder-card');
      if (!cards || !cards.length) return;

      const currentTopCard = cards[cards.length - 1];
      if (!currentTopCard || currentTopCard.dataset.swiping === 'true') return;

      const topCardId = +currentTopCard.dataset.id;

      // --- STOCK CHECK BEFORE ANIMATION ---
      if (isLike && topCardId) {
        const cachedS = window.VFS_STOCK_CACHE[topCardId] !== undefined
          ? window.VFS_STOCK_CACHE[topCardId]
          : window.VFS_STOCK_CACHE[String(topCardId)];
        const topP = getFullCatalog().find(x => x.id === topCardId || String(x.id) === String(topCardId));
        const stockVal = (cachedS !== undefined && cachedS !== null)
          ? Number(cachedS)
          : (topP && topP.stock !== undefined ? Number(topP.stock) : 99);

        if (stockVal <= 0) {
          // Reset card position — don't fly it away
          currentTopCard.style.transition = 'transform 0.3s ease-out';
          currentTopCard.style.transform = '';
          const lb = currentTopCard.querySelector('.tinder-badge.like');
          const db = currentTopCard.querySelector('.tinder-badge.dislike');
          if (lb) lb.style.opacity = 0;
          if (db) db.style.opacity = 0;
          const pName = topP ? topP.name : 'This item';
          toast(`⚠️ "${pName}" is Out of Stock!`);
          return; // DO NOT proceed with swipe
        }
      }

      currentTopCard.dataset.swiping = 'true';
      currentTopCard.style.pointerEvents = 'none';

      const likeBadge = currentTopCard.querySelector('.tinder-badge.like');
      const dislikeBadge = currentTopCard.querySelector('.tinder-badge.dislike');

      if (isLike && likeBadge) {
        likeBadge.style.opacity = '1';
      } else if (!isLike && dislikeBadge) {
        dislikeBadge.style.opacity = '1';
      }

      const flyX = isLike ? 750 : -750;
      const rotateDeg = isLike ? 25 : -25;

      currentTopCard.style.transition = 'transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.35s ease';
      currentTopCard.style.transform = `translate(${flyX}px, -20px) rotate(${rotateDeg}deg)`;
      currentTopCard.style.opacity = '0';

      setTimeout(() => {
        currentTopCard.remove();
        tinderDeckIndex++;
        swipeCount++;

        if (isLike && topCardId) {
          hasRightSwiped = true;
          addToCart(topCardId);
        }

        initTinderSwiper();

        if (swipeCount >= 20 && !hasRightSwiped) {
          triggerCategoryShiftPrompt();
        }
      }, 320);
    };

    topCard.addEventListener('touchstart', (e) => {
      startDrag(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    
    topCard.addEventListener('touchmove', (e) => {
      moveDrag(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    
    topCard.addEventListener('touchend', endDrag);

    topCard.addEventListener('mousedown', (e) => {
      startDrag(e.clientX, e.clientY);

      const mouseMoveHandler = (ev) => moveDrag(ev.clientX, ev.clientY);
      const mouseUpHandler = () => {
        endDrag();
        document.removeEventListener('mousemove', mouseMoveHandler);
        document.removeEventListener('mouseup', mouseUpHandler);
      };
      document.addEventListener('mousemove', mouseMoveHandler);
      document.addEventListener('mouseup', mouseUpHandler);
    });
  }

  function triggerCategoryShiftPrompt() {
    const modal = $('#categoryShiftModal');
    if (!modal) return;
    
    const optionsContainer = $('#catShiftOptions');
    const standardCategories = ['kadas', 'chains', 'earrings'];
    const otherCats = standardCategories.filter(c => c !== swiperCategory);
    
    optionsContainer.innerHTML = otherCats.map(cat => `
      <button class="cat-shift-btn" data-shift="${cat}">Explore ${cat}</button>
    `).join('');
    
    optionsContainer.querySelectorAll('[data-shift]').forEach(btn => {
      btn.addEventListener('click', () => {
        swiperCategory = btn.dataset.shift;
        tinderDeckIndex = 0;
        swipeCount = 0;
        hasRightSwiped = false;
        modal.classList.remove('active');
        initTinderSwiper();
      });
    });
    
    modal.classList.add('active');
  }

  // Bind keep swiping button
  const closeCatShiftBtn = $('#closeCatShiftModal');
  if (closeCatShiftBtn) {
    closeCatShiftBtn.addEventListener('click', () => {
      $('#categoryShiftModal').classList.remove('active');
      swipeCount = 0;
    });
  }

  // Bind swiper button controls
  const dislikeBtn = $('#tinderDislikeBtn');
  const likeBtn = $('#tinderLikeBtn');
  
  if (dislikeBtn) {
    dislikeBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.executeSwipe === 'function') window.executeSwipe(false);
    };
  }
  
  if (likeBtn) {
    likeBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.executeSwipe === 'function') window.executeSwipe(true);
    };
  }

  // Initialize
  initTinderSwiper();

  overlay.classList.add('active');
  document.body.style.overflow = 'hidden';
  if (window.VFSGestures && typeof window.VFSGestures.onModalOpen === 'function') {
    window.VFSGestures.onModalOpen('pdp', id);
  }

  // Swipe / Drag product navigation below the image area
  const infoEl = $('#pdpInfo');
  let pdpTouchStartX = 0;
  let pdpTouchStartY = 0;
  let pdpIsDragging = false;
  
  infoEl.ontouchstart = (e) => {
    pdpTouchStartX = e.changedTouches[0].screenX;
    pdpTouchStartY = e.changedTouches[0].screenY;
  };
  
  infoEl.ontouchend = (e) => {
    const endX = e.changedTouches[0].screenX;
    const endY = e.changedTouches[0].screenY;
    handlePdpSwipe(pdpTouchStartX, endX, pdpTouchStartY, endY, p.id);
  };
  
  infoEl.onmousedown = (e) => {
    pdpTouchStartX = e.screenX;
    pdpTouchStartY = e.screenY;
    pdpIsDragging = true;
  };
  
  infoEl.onmouseup = (e) => {
    if (!pdpIsDragging) return;
    pdpIsDragging = false;
    handlePdpSwipe(pdpTouchStartX, e.screenX, pdpTouchStartY, e.screenY, p.id);
  };
}

function closePDP() {
  const overlay = $('#pdpOverlay');
  overlay.classList.remove('active');
  document.body.style.overflow = '';
  if (window.VFSGestures && typeof window.VFSGestures.onModalClose === 'function') {
    window.VFSGestures.onModalClose('pdp');
  }
  if (currentPdpScrollListener) {
    overlay.removeEventListener('scroll', currentPdpScrollListener);
    currentPdpScrollListener = null;
  }
  const pdpContainer = document.querySelector('.pdp-container');
  if (pdpContainer) {
    pdpContainer.style.transform = '';
    pdpContainer.style.transition = '';
    pdpContainer.style.opacity = '';
    pdpContainer.removeAttribute('data-animating');
  }
}

// ── PDP Swipe Navigation Helper ──
function handlePdpSwipe(startX, endX, startY, endY, currentProductId) {
  const diffX = endX - startX;
  const diffY = endY - startY;
  
  if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 40) {
    if (diffX > 50) {
      // Swipe RIGHT -> Go back to catalog
      closePDP();
      return;
    }
    
    const p = getFullCatalog().find(x => x.id === currentProductId);
    if (!p) return;
    
    const catProducts = getFullCatalog().filter(x => x.cat === p.cat);
    if (catProducts.length <= 1) return;
    
    const curIdx = catProducts.findIndex(x => x.id === currentProductId);
    let newIdx = curIdx;
    let direction = ''; // 'left' or 'right'
    
    if (diffX < 0) {
      newIdx = (curIdx + 1) % catProducts.length; // Next product
      direction = 'left';
    } else {
      newIdx = (curIdx - 1 + catProducts.length) % catProducts.length; // Prev product
      direction = 'right';
    }
    
    const nextProduct = catProducts[newIdx];
    if (nextProduct) {
      const pdpContainer = document.querySelector('.pdp-container');
      const pdpOverlay = $('#pdpOverlay');
      if (!pdpContainer) return;
      
      // Prevent swiping while animating
      if (pdpContainer.dataset.animating === 'true') return;
      pdpContainer.dataset.animating = 'true';
      
      // Set transition style
      pdpContainer.style.transition = 'transform 0.22s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.22s ease-out';
      
      // Slide OUT
      pdpContainer.style.opacity = '0';
      if (direction === 'left') {
        pdpContainer.style.transform = 'translateX(-100%)';
      } else {
        pdpContainer.style.transform = 'translateX(100%)';
      }
      
      // After slide out completes (220ms)
      setTimeout(() => {
        // Render new product details
        openPDP(nextProduct.id);
        
        // Scroll overlay scrollbar back to top
        if (pdpOverlay) pdpOverlay.scrollTo({ top: 0 });
        
        const newPdpContainer = document.querySelector('.pdp-container');
        if (!newPdpContainer) return;
        
        // Mark as animating to prevent click interactions during transition
        newPdpContainer.dataset.animating = 'true';
        
        // Teleport to the opposite side offscreen instantly
        newPdpContainer.style.transition = 'none';
        if (direction === 'left') {
          newPdpContainer.style.transform = 'translateX(100%)';
        } else {
          newPdpContainer.style.transform = 'translateX(-100%)';
        }
        newPdpContainer.style.opacity = '0';
        
        // Force browser layout update
        newPdpContainer.offsetWidth;
        
        // Slide IN to center view smoothly
        newPdpContainer.style.transition = 'transform 0.25s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.25s ease-out';
        newPdpContainer.style.transform = 'translateX(0)';
        newPdpContainer.style.opacity = '1';
        
        // Clean up animation flags
        setTimeout(() => {
          newPdpContainer.style.transition = '';
          newPdpContainer.removeAttribute('data-animating');
        }, 260);
        
      }, 220);
    }
  }
}

function addGiftWrapToCart() {
  const giftWrapId = 99;
  const existingProduct = PRODUCTS.find(x => x.id === giftWrapId);
  if (!existingProduct) {
    PRODUCTS.push({
      id: giftWrapId,
      name: 'Premium VFS Gift Box & Ribbon',
      cat: 'services',
      meta: 'Gift Pack',
      price: 49,
      mrp: 49,
      img: 'assets/bracelets.webp',
      rating: 5,
      reviews: 0,
      badge: 'Gift'
    });
  }
  
  const existingInCart = cart.find(c => c.id === giftWrapId);
  if (!existingInCart) {
    cart.push({ id: giftWrapId, qty: 1, addedAt: Date.now() });
    saveState();
    updateCounts();
    renderCart();
  } else {
    existingInCart.addedAt = Date.now();
    saveState();
  }
}

// Back to shop button in PDP
$('#pdpBack').addEventListener('click', closePDP);

// ── Scroll to Top Behavior ──
window.addEventListener('scroll', () => {
  const btn = $('#scrollTopBtn');
  if (window.scrollY > 300) {
    btn.classList.add('show');
  } else {
    btn.classList.remove('show');
  }
});
$('#scrollTopBtn').addEventListener('click', () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// ── Catch Placeholder Links ──
document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (a && a.getAttribute('href') === '#') {
    e.preventDefault();
    toast(`${a.textContent.trim() || 'Feature'} coming soon! 💎`);
  }
});

// ── Store Locator Logic ──
const STORES = [
  {
    name: "VFS Jewels Sowcarpet",
    address: "42, 2nd Floor, Natwar Kurpa Complex, Narayana Mudali Street, Sowcarpet, George Town, Chennai - 600001",
    link: "https://www.google.com/search?q=VFS+JEWELS+Jewellery+Wholesaler+Sowcarpet+Chennai",
    badge: "Flagship Wholesaler"
  },
  {
    name: "VFS Jewels T. Nagar",
    address: "12, Usman Road, opposite Tanishq, T. Nagar, Chennai - 600017",
    link: "https://www.google.com/search?q=VFS+JEWELS+Jewellery+Wholesaler+Sowcarpet+Chennai",
    badge: "Retail Hub"
  },
  {
    name: "VFS Jewels Adyar",
    address: "85, Sardar Patel Road, opposite IIT Madras, Adyar, Chennai - 600020",
    link: "https://www.google.com/search?q=VFS+JEWELS+Jewellery+Wholesaler+Sowcarpet+Chennai",
    badge: "Boutique"
  },
  {
    name: "VFS Jewels Velachery",
    address: "4, Velachery Main Road, near Phoenix Marketcity, Velachery, Chennai - 600042",
    link: "https://www.google.com/search?q=VFS+JEWELS+Jewellery+Wholesaler+Sowcarpet+Chennai",
    badge: "Experience Center"
  }
];

function openStoreLocator() {
  const shuffled = [...STORES].sort(() => 0.5 - Math.random());
  
  const listContainer = $('#storeList');
  listContainer.innerHTML = shuffled.map(s => `
    <div class="store-card">
      <div class="store-card-name">
        <span>${s.name}</span>
        <span class="store-card-badge">${s.badge}</span>
      </div>
      <div class="store-card-address">${s.address}</div>
      <div class="store-card-actions">
        <a href="${s.link}" target="_blank" rel="noopener" class="btn-store-dir">
          Get Directions →
        </a>
      </div>
    </div>
  `).join('');

  $('#storeOverlay').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeStoreLocator() {
  $('#storeOverlay').classList.remove('active');
  document.body.style.overflow = '';
}

const openStoreBtn = $('#openStore');
if (openStoreBtn) {
  openStoreBtn.addEventListener('click', openStoreLocator);
}
$('#closeStore').addEventListener('click', closeStoreLocator);
$('#storeOverlay').addEventListener('click', (e) => {
  if (e.target === $('#storeOverlay')) {
    closeStoreLocator();
  }
});

// ── Google Review Modal Logic ──
const REVIEW_TEXT_DEFAULT = "Absolutely love VFS Jewellery! Their 18K gold-plated designs are stunning, the anti-tarnish protective shield works wonders, and the customer service is outstanding. Highly recommended for retail and wholesale purchases! 💎✨";
let selectedReviewStars = 5;

function openReviewModal() {
  const modal = $('#googleReviewModal');
  if (modal) {
    modal.classList.add('active');
  }
  const reviewText = $('#modalReviewText');
  if (reviewText) {
    reviewText.value = REVIEW_TEXT_DEFAULT;
  }
  updateReviewStars(5);
  document.body.style.overflow = 'hidden';
}

function closeReviewModal() {
  const modal = $('#googleReviewModal');
  if (modal) {
    modal.classList.remove('active');
  }
  document.body.style.overflow = '';
}

function updateReviewStars(rating) {
  selectedReviewStars = rating;
  const starsContainer = $('#modalReviewStars');
  if (!starsContainer) return;
  const starsList = starsContainer.querySelectorAll('.star');
  starsList.forEach((star, idx) => {
    if (idx < rating) {
      star.classList.add('selected');
    } else {
      star.classList.remove('selected');
    }
  });

  const labels = {
    1: 'Hated it (1/5) 😡',
    2: 'Disliked it (2/5) 🙁',
    3: 'It was OK (3/5) 😐',
    4: 'Liked it (4/5) 🙂',
    5: 'Loved it (5/5) 😍'
  };
  const labelEl = $('#revStarsLabel');
  if (labelEl) {
    labelEl.textContent = labels[rating] || 'Loved it (5/5) 😍';
  }
}

function handleReviewSubmit() {
  const modalBody = $('.rev-modal-body');
  if (!modalBody) return;
  
  const submitBtn = $('#submitReviewModal');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';
  }

  const nameVal = $('#modalReviewName').value.trim() || 'Anonymous';
  const textVal = $('#modalReviewText').value.trim() || '';
  const fileInput = $('#modalReviewFile');
  const file = fileInput && fileInput.files ? fileInput.files[0] : null;

  let fileUrl = '';
  let fileType = '';

  const processSubmit = async () => {
    const reviewId = 'rev-' + Math.floor(100000 + Math.random() * 900000);
    const newReviewObj = {
      id: reviewId,
      name: nameVal,
      rating: selectedReviewStars,
      text: textVal,
      fileUrl: fileUrl,
      fileType: fileType,
      status: 'pending', // pending approval
      date: new Date().toLocaleDateString('en-IN')
    };

    try {
      await window.VFS_DB.saveReview(newReviewObj);
      toast('Review submitted for moderation! ✓');
    } catch(err) {
      console.error("Save review failed:", err);
    }

    modalBody.innerHTML = `
      <div class="review-success-state" style="text-align:center; padding:30px 10px; animation: fadeUp 0.3s ease;">
        <div style="width:60px; height:60px; border-radius:50%; background:#27ae60; color:#fff; display:flex; align-items:center; justify-content:center; margin:0 auto 20px; font-size:3rem">✓</div>
        <h3 style="font-size:2rem; margin-bottom:10px; color:#121212">Review Submitted!</h3>
        <p style="font-size:1.35rem; color:#666; margin-bottom:20px; line-height:1.5">
          Thank you! Your review has been submitted to our moderators for verification and approval.
        </p>
      </div>
    `;

    setTimeout(() => {
      closeReviewModal();
      // Reset modal content after closing transition finishes
      setTimeout(() => {
        modalBody.innerHTML = `
          <div class="rev-modal-stars" id="modalReviewStars">
            <span class="star" data-value="1">★</span>
            <span class="star" data-value="2">★</span>
            <span class="star" data-value="3">★</span>
            <span class="star" data-value="4">★</span>
            <span class="star" data-value="5">★</span>
          </div>
          <p class="rev-stars-label" id="revStarsLabel">Excellent (5/5)</p>
          <input type="text" id="modalReviewName" placeholder="Your Name (Optional)" style="width: 100%; padding: 10px; font-size: 1.3rem; border: 1px solid #ddd; border-radius: var(--rounded-sm); outline: none; margin-bottom: 12px;">
          <textarea id="modalReviewText" rows="5" placeholder="Share details of your experience..."></textarea>
          <div style="margin: 15px 0 10px; text-align: left;">
            <label for="modalReviewFile" style="font-size: 1.25rem; font-weight: 700; color: #555; display: block; margin-bottom: 6px;">Upload Photo or Video (unboxing/reel)</label>
            <input type="file" id="modalReviewFile" accept="image/*,video/*" style="font-size: 1.2rem; cursor: pointer;">
          </div>
          <div class="rev-modal-actions">
            <button class="btn-rev-cancel" id="cancelReviewModal">Cancel</button>
            <button class="btn-rev-submit" id="submitReviewModal">Post Review</button>
          </div>
        `;
        // Re-attach listeners
        $('#cancelReviewModal').addEventListener('click', closeReviewModal);
        $('#submitReviewModal').addEventListener('click', handleReviewSubmit);
        $('#modalReviewStars').querySelectorAll('.star').forEach(s => {
          s.addEventListener('click', () => {
            const val = +s.dataset.value;
            updateReviewStars(val);
          });
        });
      }, 500);
    }, 2500);
  };

  if (file) {
    const reader = new FileReader();
    reader.onload = function(e) {
      fileUrl = e.target.result;
      fileType = file.type.startsWith('video/') ? 'video' : 'image';
      processSubmit();
    };
    reader.onerror = () => {
      processSubmit();
    };
    reader.readAsDataURL(file);
  } else {
    processSubmit();
  }
}

// Bind Review Modal events
const openReviewBtn = $('#openReviewBtn');
if (openReviewBtn) {
  openReviewBtn.addEventListener('click', () => {
    window.open('https://www.google.com/maps/place/VFS+JEWELS+%7C+Jewellery+Wholesaler/@13.0901146,80.2750305,17z/data=!3m1!4b1!4m6!3m5!1s0x3a526f9d5c41e319:0x29aceb97e623fc2a!8m2!3d13.0901094!4d80.2799014!16s%2Fg%2F11vt81tvl1?entry=ttu&g_ep=EgoyMDI2MDYyOS4wIKXMDSoASAFQAw%3D%3D', '_blank');
  });
}
const closeReviewModalBtn = $('#closeReviewModal');
if (closeReviewModalBtn) {
  closeReviewModalBtn.addEventListener('click', closeReviewModal);
}
const cancelReviewModalBtn = $('#cancelReviewModal');
if (cancelReviewModalBtn) {
  cancelReviewModalBtn.addEventListener('click', closeReviewModal);
}
const submitReviewBtn = $('#submitReviewModal');
if (submitReviewBtn) {
  submitReviewBtn.addEventListener('click', handleReviewSubmit);
}
const googleReviewModalEl = $('#googleReviewModal');
if (googleReviewModalEl) {
  googleReviewModalEl.addEventListener('click', (e) => {
    if (e.target === googleReviewModalEl) {
      closeReviewModal();
    }
  });
}
const modalStars = $$('#modalReviewStars .star');
modalStars.forEach(star => {
  star.addEventListener('click', () => {
    const val = +star.dataset.value;
    updateReviewStars(val);
  });
});

// Also update Escape key listener to close this modal
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeReviewModal();
  }
});

// ── Video Call Modal Logic ──
function openVCModal() {
  const modal = $('#vcModal');
  if (modal) {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    if (typeof initLiveSlotBooking === 'function') {
      initLiveSlotBooking();
    }
  }
}

function closeVCModal() {
  const modal = $('#vcModal');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }
}

const openVCDialogBtn = $('#openVCDialog');
if (openVCDialogBtn) {
  openVCDialogBtn.addEventListener('click', openVCModal);
}
const closeVCModalBtn = $('#closeVCModal');
if (closeVCModalBtn) {
  closeVCModalBtn.addEventListener('click', closeVCModal);
}

// ── How to Order Guide Modal Logic ──
function openGuideModal() {
  const modal = $('#guideModal');
  if (modal) {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
}

function closeGuideModal() {
  const modal = $('#guideModal');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }
}

window.closeGuideAndOpenVC = function() {
  closeGuideModal();
  setTimeout(openVCModal, 300);
};

const openGuideBtn = $('#openGuideBtn');
if (openGuideBtn) {
  openGuideBtn.addEventListener('click', openGuideModal);
}
const closeGuideModalBtn = $('#closeGuideModal');
if (closeGuideModalBtn) {
  closeGuideModalBtn.addEventListener('click', closeGuideModal);
}
const backToShopBtn = $('#btnBackToShopFromGuide');
if (backToShopBtn) {
  backToShopBtn.addEventListener('click', closeGuideModal);
}
const guideToVCBtn = $('#guideToVCBtn');
if (guideToVCBtn) {
  guideToVCBtn.addEventListener('click', window.closeGuideAndOpenVC);
}
const guideModalEl = $('#guideModal');
if (guideModalEl) {
  guideModalEl.addEventListener('click', (e) => {
    if (e.target === guideModalEl) {
      closeGuideModal();
    }
  });
}
const vcModalEl = $('#vcModal');
if (vcModalEl) {
  vcModalEl.addEventListener('click', (e) => {
    if (e.target === vcModalEl) {
      closeVCModal();
    }
  });
}

// Form submission handler
const vcForm = $('#vcForm');
if (vcForm) {
  vcForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#vcName').value.trim();
    const phone = $('#vcPhone').value.trim();
    const slot = $('input[name="vcTime"]:checked').value;

    const message = `Hi VFS Jewellery! I'd like to schedule a Live Video Call to view your jewellery collection.\n\nName: ${name}\nWhatsApp: ${phone}\nPreferred Slot: ${slot}`;

    const waLink = `https://wa.me/919025327860?text=${encodeURIComponent(message)}`;
    
    // Open in new tab
    window.open(waLink, '_blank');
    
    // Reset and close
    vcForm.reset();
    closeVCModal();
    toast('Video Call request sent! 📞');
  });
}

// Escape key listener extension
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeVCModal();
  }
});

// ── Customer Order Tracking Overlay ──
const footerTrackOrderBtn = $('#footerTrackOrder');
if (footerTrackOrderBtn) {
  footerTrackOrderBtn.addEventListener('click', (e) => {
    e.preventDefault();
    $('#trackingOverlay').classList.add('active');
    document.body.style.overflow = 'hidden';
  });
}

const headerTrackBtn = $('#openTracking');
if (headerTrackBtn) {
  headerTrackBtn.addEventListener('click', (e) => {
    e.preventDefault();
    $('#trackingOverlay').classList.add('active');
    document.body.style.overflow = 'hidden';
  });
}

const closeTrackingBtn = $('#closeTracking');
if (closeTrackingBtn) {
  closeTrackingBtn.addEventListener('click', () => {
    $('#trackingOverlay').classList.remove('active');
    document.body.style.overflow = '';
  });
}

const btnTrackOrder = $('#btnTrackOrder');
if (btnTrackOrder) {
  btnTrackOrder.addEventListener('click', async () => {
    const orderId = $('#trackInput').value.trim();
    const detailsContainer = $('#trackingDetails');
    if (!orderId) {
      toast('Please enter an Order ID');
      return;
    }
    
    // Retrieve orders via VFS_DB wrapper
    const ordersList = await window.VFS_DB.getOrders();
    const order = ordersList.find(o => o.id.toLowerCase() === orderId.toLowerCase());
    
    if (!order) {
      detailsContainer.style.display = 'block';
      detailsContainer.innerHTML = `
        <div style="text-align:center;padding:20px;color:var(--color-error);font-size:1.5rem;font-weight:700;">
          ⚠ Order ID not found. Please check your spelling or verify payment screenshot.
        </div>
      `;
      return;
    }
    
    // Render stepper progress and order info
    let activeStep = 1; // 1: Confirmed
    if (order.status === 'paid') activeStep = 2; // 2: Paid
    if (order.trackingId) activeStep = 3; // 3: Shipped
    if (order.status === 'delivered') activeStep = 5; // 5: Delivered
    
    let linePct = 0;
    if (activeStep === 2) linePct = 25;
    if (activeStep === 3) linePct = 50;
    if (activeStep === 4) linePct = 75;
    if (activeStep === 5) linePct = 100;
    
    const step1Active = 'active';
    const step2Active = activeStep >= 2 ? 'active' : '';
    const step3Active = activeStep >= 3 ? 'active' : '';
    const step4Active = activeStep >= 4 ? 'active' : '';
    const step5Active = activeStep >= 5 ? 'active' : '';
    
    const itemsText = order.items.map(item => `
      <div style="display:flex;justify-content:space-between;font-size:1.3rem;margin-bottom:6px;border-bottom:1px dashed #eee;padding-bottom:6px;">
        <span>${item.name} <strong>x ${item.qty}</strong></span>
        <span>${fmt(item.price * item.qty)}</span>
      </div>
    `).join('');
    
    const trackingDetailsHtml = `
      <div class="tracking-container">
        <div class="tracking-info-grid">
          <div class="tracking-info-block">
            <p><strong>Order ID:</strong> ${order.id}</p>
            <p><strong>Order Date:</strong> ${order.date}</p>
            <p><strong>Shipping Status:</strong> <span style="text-transform:uppercase;font-weight:700;color:${order.trackingId ? '#27ae60' : '#f39c12'}">${order.trackingId ? 'Shipped' : 'Pending Shipment'}</span></p>
          </div>
          <div class="tracking-info-block">
            <p><strong>Customer:</strong> ${order.name}</p>
            <p><strong>Carrier:</strong> ${order.carrier}</p>
            <p><strong>Payment Status:</strong> <span style="text-transform:uppercase;font-weight:700;color:${order.status === 'paid' ? '#27ae60' : '#d9534f'}">${order.status}</span></p>
          </div>
        </div>
        
        <!-- Stepper Progress -->
        <div class="stepper-container">
          <div class="stepper-line"><div class="stepper-line-progress" style="width: ${linePct}%"></div></div>
          
          <div class="step-node ${step1Active}">
            1
            <div class="step-label">Confirmed</div>
          </div>
          <div class="step-node ${step2Active}">
            2
            <div class="step-label">Paid</div>
          </div>
          <div class="step-node ${step3Active}">
            3
            <div class="step-label">Shipped</div>
          </div>
          <div class="step-node ${step4Active}">
            4
            <div class="step-label">In Transit</div>
          </div>
          <div class="step-node ${step5Active}">
            5
            <div class="step-label">Delivered</div>
          </div>
        </div>
        
        <!-- Items Summary -->
        <div style="margin-top:30px;text-align:left;">
          <h4 style="font-size:1.5rem;margin-bottom:12px;text-transform:uppercase;color:var(--color-primary-70);">Items Summary</h4>
          ${itemsText}
          <div style="display:flex;justify-content:space-between;font-weight:700;font-size:1.5rem;margin-top:12px;color:var(--color-secondary);">
            <span>Total Paid/Payable:</span>
            <span>${fmt(order.total)}</span>
          </div>
        </div>
        
        <!-- Shipping Carrier / Barcode Details -->
        ${order.trackingId ? `
          <div style="margin-top:30px;background:var(--color-primary-10);border:1px dashed var(--color-secondary);padding:20px;border-radius:var(--rounded-md);text-align:left;">
            <h4 style="font-size:1.5rem;margin-bottom:10px;text-transform:uppercase;color:var(--color-secondary);font-weight:700;">Carrier Info: ${order.carrier}</h4>
            <p style="font-size:1.35rem;margin-bottom:12px;">Your order has been shipped via <strong>${order.carrier}</strong> with tracking number: <strong style="font-size:1.45rem">${order.trackingId}</strong>.</p>
            
            <!-- Barcode simulation -->
            <div style="display:inline-block;padding:10px;background:#fff;border:1px solid #ccc;margin-bottom:12px;">
              <div style="display:flex;height:40px;align-items:stretch;width:180px;">
                ${Array.from({length: 30}).map(() => {
                  const width = [1, 2, 3, 4][Math.floor(Math.random() * 4)];
                  const space = [1, 2, 3][Math.floor(Math.random() * 3)];
                  return `<div style="background:#000;width:${width}px;margin-right:${space}px;"></div>`;
                }).join('')}
              </div>
              <div style="font-family:monospace;font-size:1.1rem;text-align:center;letter-spacing:4px;margin-top:4px;">${order.trackingId}</div>
            </div>
            
            <div style="margin-top:10px;display:flex;gap:12px;flex-wrap:wrap;">
              <a href="https://www.google.com/search?q=${order.carrier}+tracking+${order.trackingId}" target="_blank" rel="noopener" class="btn-primary" style="display:inline-block;padding:8px 20px;font-size:1.2rem;text-decoration:none;">
                Track on Official Site →
              </a>
              <button onclick="downloadCustomerInvoicePDF('${order.id}')" class="btn-primary" style="display:inline-block;padding:8px 20px;font-size:1.2rem;background:#27ae60;border:none;cursor:pointer;">
                Download Invoice PDF 📄
              </button>
            </div>
            
            <!-- VFS Returns Centre Module -->
            <div class="return-centre-box" style="margin-top:30px;border-top:1px dashed #ccc;padding-top:20px;">
              <h4 style="font-size:1.5rem;margin-bottom:10px;text-transform:uppercase;color:var(--color-secondary);font-weight:700;">🔄 VFS Returns Centre</h4>
              
              ${order.returnStatus === 'pending' ? `
                <div style="background:#fffaf0;border:1px solid #f0ad4e;color:#c0392b;padding:15px;border-radius:var(--rounded-md);font-size:1.3rem;">
                  ⏳ <strong>Return Requested: Awaiting Verification</strong><br>
                  We have received your unboxing video and invoice screenshot. Our verification team is checking the details. Upon defect confirmation, your refund will be credited directly as points to your wallet!
                </div>
              ` : order.returnStatus === 'approved' ? `
                <div style="background:#eafaf1;border:1px solid #2ecc71;color:#27ae60;padding:15px;border-radius:var(--rounded-md);font-size:1.3rem;">
                  ✅ <strong>Return Approved: Store Credits Granted</strong><br>
                  Your return request was approved! Credit points representing your full refund value have been added to your account wallet.
                </div>
              ` : order.returnStatus === 'rejected' ? `
                <div style="background:#fdf2f2;border:1px solid #f8d7da;color:#c53030;padding:15px;border-radius:var(--rounded-md);font-size:1.3rem;">
                  ❌ <strong>Return Request Declined</strong><br>
                  Our validation team could not confirm the defect from the unboxing video provided. For disputes, please contact us on WhatsApp.
                </div>
              ` : `
                <!-- No return requested yet -->
                <p style="font-size:1.3rem;color:#666;margin-bottom:16px;line-height:1.5;">
                  To request a return, you must upload a **photo of your invoice** (downloaded above) and a **continuous unboxing video** recorded when receiving the parcel.
                </p>
                <button onclick="toggleReturnForm()" class="btn-primary" style="background:#121212;color:#D4AF37;border:1px solid #D4AF37;padding:8px 20px;font-size:1.2rem;cursor:pointer;">
                  Request a Return
                </button>
                
                <form id="returnsSubmitForm" style="display:none;margin-top:20px;background:#fcfcfc;padding:20px;border:1px dashed #ddd;border-radius:var(--rounded-md);" onsubmit="submitReturnRequest(event, '${order.id}', '${order.phone}')">
                  <!-- Test/Debug helper -->
                  <a href="#" id="btnAutofillReturnProofs" onclick="autofillReturnProofs(event)" style="font-size:1.15rem;color:var(--color-secondary);margin-bottom:12px;display:block;font-weight:700;text-decoration:underline;">[Testing: Auto-fill Mock Proofs]</a>
                  
                  <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;text-align:left;">
                    <label style="font-size:1.15rem;font-weight:700;color:#555;text-transform:uppercase;">1. Upload Invoice Photo/Screenshot</label>
                    <input type="file" id="retInvoiceFile" accept="image/*" style="font-size:1.2rem;">
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;text-align:left;">
                    <label style="font-size:1.15rem;font-weight:700;color:#555;text-transform:uppercase;">2. Upload Unboxing Video (Max 15MB)</label>
                    <input type="file" id="retVideoFile" accept="video/*" style="font-size:1.2rem;">
                  </div>
                  <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:16px;text-align:left;">
                    <label style="font-size:1.15rem;font-weight:700;color:#555;text-transform:uppercase;">3. Describe the Defect</label>
                    <textarea id="retDefectDesc" rows="3" placeholder="Explain what defect was detected during unboxing..." required style="padding:10px;font-size:1.3rem;border:1px solid #ddd;border-radius:4px;outline:none;font-family:sans-serif;width:100%;"></textarea>
                  </div>
                  <button type="submit" id="btnSubmitRet" class="btn-primary" style="width:100%;padding:10px;font-size:1.30rem;justify-content:center;">
                    Submit Return Request
                  </button>
                </form>
              `}
            </div>
          </div>
        ` : `
          <div style="margin-top:30px;background:#fffaf0;border:1px dashed #f0ad4e;padding:15px;border-radius:var(--rounded-md);text-align:left;font-size:1.3rem;">
            ℹ Your order is confirmed and is currently being processed. Once payment is confirmed and our logistics partner scans the tracking barcode, your tracking details will appear here.
          </div>
        `}
      </div>
    `;
    
    detailsContainer.innerHTML = trackingDetailsHtml;
    detailsContainer.style.display = 'block';
  });
}

// Escape key listener tracking extension
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const trackingOverlay = $('#trackingOverlay');
    if (trackingOverlay) {
      trackingOverlay.classList.remove('active');
      document.body.style.overflow = '';
    }
  }
});

// ── Init ──
// ── Customer PDF Invoice Downloader ──
window.downloadCustomerInvoicePDF = async function(orderId) {
  // Retrieve orders via VFS_DB wrapper
  const ordersList = await window.VFS_DB.getOrders();
  
  const order = ordersList.find(o => o.id === orderId);
  if (!order) return;

  toast("Generating invoice PDF... 📄");

  // Create invisible wrapper container to force layout painting
  const wrapper = document.createElement('div');
  wrapper.style.position = 'absolute';
  wrapper.style.top = '0';
  wrapper.style.left = '-9999px';
  wrapper.style.width = '750px';
  wrapper.style.height = 'auto';
  wrapper.style.overflow = 'visible';
  wrapper.style.zIndex = '-9999';
  wrapper.style.pointerEvents = 'none';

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

  tempDiv.innerHTML = `
    <div style="border: 1px solid #dddddd; padding: 30px; background: #ffffff; color: #000000;">
      <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #D4AF37; padding-bottom: 20px; margin-bottom: 20px;">
        <div>
          <div style="font-size: 24px; font-weight: 900; letter-spacing: 2px; color: #000000;">VFS JEWELS<span style="color:#D4AF37;">.</span></div>
          <p style="font-size: 8.5pt; color: #666666; margin: 4px 0 0 0;">Handcrafted Premium Imitation Jewellery</p>
        </div>
        <div style="text-align: right; font-size: 9.5pt; line-height: 1.4; color: #000000;">
          <h2 style="color: #D4AF37; text-transform: uppercase; font-size: 16px; margin: 0 0 6px 0;">INVOICE</h2>
          <p style="margin: 2px 0;"><strong>Invoice ID:</strong> INV-${order.id.replace('#', '')}</p>
          <p style="margin: 2px 0;"><strong>Order ID:</strong> ${order.id}</p>
          <p style="margin: 2px 0;"><strong>Date:</strong> ${order.date}</p>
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
          <strong>${order.name}</strong><br>
          Address: ${order.address}<br>
          City: ${order.city} - ${order.pincode}<br>
          Phone: +91 ${order.phone}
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
          <tr>
            <td style="padding: 4px 0; color: #000000;">Subtotal:</td>
            <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #000000;">${fmt(order.subtotal)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #000000;">Shipping Fee:</td>
            <td style="text-align: right; font-weight: 700; padding: 4px 0; color: #000000;">${fmt(order.shipping)}</td>
          </tr>
          <tr>
            <td style="padding: 4px 0; color: #555555; font-size: 8.5pt;">GST 3% (Inclusive):</td>
            <td style="text-align: right; font-weight: 600; padding: 4px 0; color: #555555; font-size: 8.5pt;">${fmt(Math.round((order.subtotal || 0) * 0.03 / 1.03))} (Included)</td>
          </tr>
          <tr style="font-size: 11pt; font-weight: 900; border-top: 1px solid #dddddd; color: #000000;">
            <td style="padding: 8px 0 0 0; color: #000000;">Grand Total:</td>
            <td style="text-align: right; padding: 8px 0 0 0; color: #000000;">${fmt(order.total)}</td>
          </tr>
        </table>
      </div>
      
      ${order.trackingId ? `
        <div style="text-align: center; margin: 25px 0; color: #000000;">
          <p style="font-size: 8pt; color: #666666; margin: 0 0 6px 0;">Shipping Partner: <strong>${order.carrier}</strong></p>
          <div style="display: inline-flex; height: 35px; align-items: stretch; width: 180px;">
            ${Array.from({length: 34}).map(() => {
              const width = [1, 2, 3][Math.floor(Math.random() * 3)];
              const space = [1, 2][Math.floor(Math.random() * 2)];
              return `<div style="background:#000000;width:${width}px;margin-right:${space}px;height:100%"></div>`;
            }).join('')}
          </div>
          <div style="font-family: monospace; font-size: 9pt; letter-spacing: 5px; margin-top: 6px; color: #000000;">${order.trackingId}</div>
        </div>
      ` : ''}
      
      <div style="text-align: center; font-size: 8.5pt; color: #777777; margin-top: 40px; border-top: 1px dashed #dddddd; padding-top: 15px;">
        <p style="margin: 0 0 4px 0;">This is a computer-generated invoice. No signature required.</p>
        <p style="margin: 0; font-weight: 700; color: #000000;">Thank you for your business! VFS Jewellery Sowcarpet</p>
      </div>
    </div>
  `;
  
  wrapper.appendChild(tempDiv);
  document.body.appendChild(wrapper);
  
  const opt = {
    margin:       [0.4, 0.4],
    filename:     `VFS_Invoice_${order.id.replace('#', '')}.pdf`,
    image:        { type: 'jpeg', quality: 0.98 },
    html2canvas:  { scale: 2, useCORS: true, scrollY: 0, scrollX: 0 },
    jsPDF:        { unit: 'in', format: 'letter', orientation: 'portrait' }
  };
  
  html2pdf().set(opt).from(tempDiv).save().then(() => {
    wrapper.remove();
    toast(`PDF invoice downloaded! 📄`);
  }).catch(err => {
    console.error("PDF generation error:", err);
    wrapper.remove();
    alert("PDF generation failed: " + err.message);
  });
};

// ── Hash Routing for Direct Product Links ──
function checkHashRoute() {
  const hash = window.location.hash;
  if (hash) {
    const match = hash.match(/#product[\/-](\d+)/);
    if (match) {
      const productId = parseInt(match[1]);
      setTimeout(() => {
        openPDP(productId);
      }, 300); // slight delay to ensure dynamic products render first
    }
  }
}

let initAppCalled = false;
async function initApp() {
  if (initAppCalled) return;
  initAppCalled = true;

  // Detect WhatsApp Referral (1% discount activation)
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('ref') === 'wa' || urlParams.get('whatsapp') === 'true') {
    localStorage.setItem('vfs_wa_referral', 'true');
    toast('🎉 Special 1% WhatsApp Discount Activated!');
  }

  // 1. Load full live catalog (281 items) from vfs-products.json FIRST
  try {
    const res = await fetch(`vfs-products.json?t=${Date.now()}`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        PRODUCTS.length = 0;
        PRODUCTS.push(...data.filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo'));
        window.VFS_PRODUCTS_CACHE = [...PRODUCTS];
      }
    }
  } catch (e) {
    console.error("Failed to load products from live catalog:", e);
  }

  // Purge any stale demo category or demo product from localStorage
  try {
    let cats = JSON.parse(localStorage.getItem('vfs_custom_categories') || '[]');
    if (Array.isArray(cats) && cats.some(c => String(c).trim().toLowerCase() === 'demo')) {
      cats = cats.filter(c => String(c).trim().toLowerCase() !== 'demo');
      localStorage.setItem('vfs_custom_categories', JSON.stringify(cats));
    }
    let prods = JSON.parse(localStorage.getItem('vfs_custom_products') || '[]');
    if (Array.isArray(prods) && prods.some(p => p && (String(p.id) === '999' || String(p.sku || '').toUpperCase() === 'DEMO-001' || String(p.cat || '').trim().toLowerCase() === 'demo'))) {
      prods = prods.filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo');
      localStorage.setItem('vfs_custom_products', JSON.stringify(prods));
    }
  } catch(e) {}

  // If local cache of edited products exists, merge it immediately for instantaneous display
  try {
    const local = localStorage.getItem('vfs_custom_products');
    if (local) {
      const customList = JSON.parse(local);
      if (Array.isArray(customList) && customList.length > 0) {
        const map = new Map();
        PRODUCTS.forEach(p => map.set(String(p.id), p));
        customList.forEach(p => {
          const idKey = String(p.id || p.sku || '');
          if (idKey && map.has(idKey)) {
            map.set(idKey, { ...map.get(idKey), ...p });
          } else if (idKey) {
            map.set(idKey, p);
          }
        });
        window.VFS_PRODUCTS_CACHE = Array.from(map.values()).filter(p => p && String(p.id) !== '999' && String(p.sku || '').toUpperCase() !== 'DEMO-001' && String(p.cat || '').trim().toLowerCase() !== 'demo');
        PRODUCTS.length = 0;
        PRODUCTS.push(...window.VFS_PRODUCTS_CACHE);
      }
    }
  } catch(e) {}

  // 2. Ensure Cloud configuration (Firebase Firestore connection) merges on top
  await initCloudConfig();

  // Build stock cache from merged catalog
  PRODUCTS.forEach(p => {
    const s = (p.stock !== undefined && p.stock !== null) ? Number(p.stock) : 0;
    window.VFS_STOCK_CACHE[p.id] = s;
    window.VFS_STOCK_CACHE[String(p.id)] = s;
  });

  // Execute 24-hour expiration and out of stock cart pruning
  pruneCart();

  checkHashRoute();
  renderProducts(null);
  renderTestimonials();
  renderInstaReels();
  renderProductShelves();
  updateCounts();
  setupShoppingMode(); // registers VFS_UPDATE_LOCK_UI
  setupBirthdayCircle();
  handleRouting();

  // Now that Firestore is ready and VFS_UPDATE_LOCK_UI is registered,
  // sync membership status instantly — no 2-second lag.
  if (window.VFS_CHECK_WHOLESALE_STATUS) {
    window.VFS_CHECK_WHOLESALE_STATUS();
  }
  // Also handle Google redirect auth result immediately
  handleGoogleRedirectResult();
}

async function renderInstaReels() {
  const section = $('#instaReelsSection');
  const grid = $('#instaReelsGrid');
  if (!section || !grid) return;

  try {
    const data = await window.VFS_DB.getSettings('instagram_reels');
    if (data && data.url) {
      const urls = data.url.split(/[\s,\n\r]+/).filter(u => u.trim().length > 0);
      const shortcodes = [];
      
      urls.forEach(url => {
        const match = url.trim().match(/(?:\/reel\/|\/p\/|\/reels\/)([A-Za-z0-9_-]+)/);
        if (match && match[1]) {
          shortcodes.push(match[1]);
        }
      });
      
      if (shortcodes.length > 0) {
        grid.innerHTML = shortcodes.map(shortcode => `
          <div class="reel-embed-card">
            <iframe src="https://www.instagram.com/reel/${shortcode}/embed" frameborder="0" scrolling="no" allowtransparency="true"></iframe>
          </div>
        `).join('');
        section.style.display = 'block';
        return;
      }
    }
  } catch (err) {
    console.error("Failed to load Instagram reels:", err);
  }
  section.style.display = 'none';
}

function pruneCart() {
  const now = Date.now();
  let expired = false;
  let oosCount = 0;
  const oosNames = [];
  
  cart = cart.filter(item => {
    // Check 24-hour expiration
    if (item.addedAt && (now - item.addedAt > 24 * 60 * 60 * 1000)) {
      expired = true;
      return false;
    }
    
    // Check out-of-stock
    const stock = window.VFS_STOCK_CACHE[item.id];
    if (stock !== undefined && stock <= 0) {
      oosCount++;
      const fullCatalog = getFullCatalog();
      const p = fullCatalog.find(x => x.id === item.id);
      if (p) oosNames.push(p.name);
      return false;
    }
    
    return true;
  });
  
  if (expired || oosCount > 0) {
    saveState();
    updateCounts();
    renderCart();
    if (expired) {
      toast('Expired items (older than 24h) were removed from your cart');
    }
    if (oosCount > 0) {
      toast(`Sold out items removed from cart: ${oosNames.join(', ')}`);
    }
  }
}

window.addEventListener('load', initApp);
window.addEventListener('hashchange', checkHashRoute);

// Execute immediately if DOM content is already parsed/loading
if (document.readyState === 'complete' || document.readyState === 'interactive') {
  initApp();
}

// ── MOBILE SIDE DRAWER NAVIGATION ──
const mobileNavDrawer = $('#mobileNavDrawer');
const openMobileNavBtn = $('#openMobileNav');
const closeMobileNavBtn = $('#closeMobileNav');
const drawerSearchInput = $('#drawerSearchInput');
const drawerCategoriesList = $('#drawerCategoriesList');

// Toggle Drawer Open/Close
if (openMobileNavBtn && mobileNavDrawer) {
  openMobileNavBtn.addEventListener('click', () => {
    mobileNavDrawer.classList.add('active');
    document.body.style.overflow = 'hidden';
    populateDrawerCategories();
  });
}

if (closeMobileNavBtn && mobileNavDrawer) {
  closeMobileNavBtn.addEventListener('click', () => {
    mobileNavDrawer.classList.remove('active');
    document.body.style.overflow = '';
  });
}

// Close drawer if clicking backdrop overlay
if (mobileNavDrawer) {
  mobileNavDrawer.addEventListener('click', (e) => {
    if (e.target === mobileNavDrawer) {
      mobileNavDrawer.classList.remove('active');
      document.body.style.overflow = '';
    }
  });
}

// Switch Tabs inside Side Drawer
const drawerTabBtns = document.querySelectorAll('.drawer-tab-btn');
drawerTabBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    // Remove active state from headers
    drawerTabBtns.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    
    // Switch active panels
    const tabName = btn.dataset.tab;
    const tabContents = document.querySelectorAll('.drawer-tab-content');
    tabContents.forEach(content => content.classList.remove('active'));
    
    if (tabName === 'menu') {
      const panel = $('#tabContentMenu');
      if (panel) panel.classList.add('active');
    } else {
      const panel = $('#tabContentCategories');
      if (panel) panel.classList.add('active');
    }
  });
});

// Populate Drawer Categories list dynamically
function populateDrawerCategories() {
  if (!drawerCategoriesList) return;
  drawerCategoriesList.innerHTML = '';
  
  const allCats = getAllCategories();
  
  allCats.forEach(cat => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = '#category=' + cat;
    a.className = 'drawer-nav-link';
    a.textContent = formatCategoryLabel(cat).toUpperCase();
    a.addEventListener('click', (e) => {
      e.preventDefault();
      // Close drawer
      if (mobileNavDrawer) {
        mobileNavDrawer.classList.remove('active');
        document.body.style.overflow = '';
      }
      
      window.location.hash = '#category=' + cat;
    });
    li.appendChild(a);
    drawerCategoriesList.appendChild(li);
  });
}

// Search field triggers
if (drawerSearchInput) {
  // Enter key press triggers storefront search
  drawerSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      triggerDrawerSearch();
    }
  });
}

function triggerDrawerSearch() {
  const query = drawerSearchInput.value.trim().toLowerCase();
  if (mobileNavDrawer) {
    mobileNavDrawer.classList.remove('active');
    document.body.style.overflow = '';
  }
  
  // Set storefront search bar value & trigger search
  const storefrontSearchInput = $('#searchInput');
  if (storefrontSearchInput) {
    storefrontSearchInput.value = query;
    // Dispatch input event to fire the real-time search listener in storefront
    storefrontSearchInput.dispatchEvent(new Event('input'));
  }
  
  // Scroll storefront to catalog list
  const target = document.getElementById('products');
  if (target) {
    target.scrollIntoView({ behavior: 'smooth' });
  }
}

// Menu Nav Link scroll overrides
const drawerNavLinks = document.querySelectorAll('.drawer-nav-link');
drawerNavLinks.forEach(link => {
  link.addEventListener('click', (e) => {
    const targetAttr = link.dataset.target;
    if (!targetAttr) return;
    
    // Close drawer
    if (mobileNavDrawer) {
      mobileNavDrawer.classList.remove('active');
      document.body.style.overflow = '';
    }
    
    if (targetAttr === 'home') {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (targetAttr === 'about') {
      e.preventDefault();
      const target = document.getElementById('trust');
      if (target) target.scrollIntoView({ behavior: 'smooth' });
    } else if (targetAttr === 'shop') {
      e.preventDefault();
      // Show full catalog
      renderProducts(null);
      const target = document.getElementById('products');
      if (target) target.scrollIntoView({ behavior: 'smooth' });
    } else if (targetAttr === 'contact') {
      e.preventDefault();
      const target = document.getElementById('store');
      if (target) target.scrollIntoView({ behavior: 'smooth' });
    } else if (targetAttr === 'shipping-policy') {
      e.preventDefault();
      if (shippingPolicyModal) {
        shippingPolicyModal.classList.add('active');
        document.body.style.overflow = 'hidden';
      }
    }
  });
});

// ── Return Policy Modal Listeners ──
const returnPolicyModal = $('#returnPolicyModal');
const openPolicyBtn = $('#footerReturnsPolicy');
const closePolicyBtn = $('#closeReturnPolicy');
const policyTrackBtn = $('#btnPolicyTrackOrder');

if (openPolicyBtn && returnPolicyModal) {
  openPolicyBtn.addEventListener('click', (e) => {
    e.preventDefault();
    returnPolicyModal.classList.add('active');
    document.body.style.overflow = 'hidden';
  });
}

if (closePolicyBtn && returnPolicyModal) {
  closePolicyBtn.addEventListener('click', () => {
    returnPolicyModal.classList.remove('active');
    document.body.style.overflow = '';
  });
}

if (policyTrackBtn && returnPolicyModal) {
  policyTrackBtn.addEventListener('click', () => {
    returnPolicyModal.classList.remove('active');
    document.body.style.overflow = '';
    // Open tracking overlay
    const trackingOverlay = $('#trackingOverlay');
    if (trackingOverlay) {
      trackingOverlay.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  });
}

// ── Shipping Policy Modal Listeners ──
const shippingPolicyModal = $('#shippingPolicyModal');
const openShippingBtn = $('#footerShippingPolicy');
const closeShippingBtn = $('#closeShippingPolicy');
const policyCloseShippingBtn = $('#btnPolicyCloseShipping');

if (openShippingBtn && shippingPolicyModal) {
  openShippingBtn.addEventListener('click', (e) => {
    e.preventDefault();
    shippingPolicyModal.classList.add('active');
    document.body.style.overflow = 'hidden';
  });
}

if (closeShippingBtn && shippingPolicyModal) {
  closeShippingBtn.addEventListener('click', () => {
    shippingPolicyModal.classList.remove('active');
    document.body.style.overflow = '';
  });
}

if (policyCloseShippingBtn && shippingPolicyModal) {
  policyCloseShippingBtn.addEventListener('click', () => {
    shippingPolicyModal.classList.remove('active');
    document.body.style.overflow = '';
  });
}

if (shippingPolicyModal) {
  shippingPolicyModal.addEventListener('click', (e) => {
    if (e.target === shippingPolicyModal) {
      shippingPolicyModal.classList.remove('active');
      document.body.style.overflow = '';
    }
  });
}

// ── Returns Request Form Logic ──
window.toggleReturnForm = function() {
  const form = document.getElementById('returnsSubmitForm');
  if (form) {
    form.style.display = form.style.display === 'none' ? 'block' : 'none';
  }
}

window.submitReturnRequest = async function(event, orderId, phone) {
  event.preventDefault();
  
  const invoiceInput = document.getElementById('retInvoiceFile');
  const videoInput = document.getElementById('retVideoFile');
  const descInput = document.getElementById('retDefectDesc');
  const submitBtn = document.getElementById('btnSubmitRet');
  
  const debugFilled = document.getElementById('returnsSubmitForm').dataset.debugFilled === "true";
  
  if (!invoiceInput || !videoInput || !descInput || !submitBtn) return;
  if (!debugFilled && (!invoiceInput.files[0] || !videoInput.files[0])) {
    toast('Please upload invoice photo & unboxing video');
    return;
  }
  if (!descInput.value.trim()) {
    toast('Please describe the defect');
    return;
  }
  
  submitBtn.disabled = true;
  submitBtn.textContent = 'Uploading files & submitting...';
  
  const defectDesc = descInput.value.trim();
  
  const handleSuccess = async (invoiceURL, videoURL) => {
    // Save return request
    const returnObj = {
      id: 'RET-' + Date.now().toString().slice(-4),
      orderId: orderId,
      phone: phone,
      invoice: invoiceURL,
      video: videoURL,
      desc: defectDesc,
      status: 'pending',
      date: new Date().toLocaleDateString('en-IN')
    };
    
    await window.VFS_DB.saveReturn(returnObj);
    
    // Update order returnStatus to pending
    await window.VFS_DB.updateOrder(orderId, { returnStatus: 'pending' });
    
    toast('Return submitted successfully! 🔄');
    
    // Re-trigger order tracking display to show "pending verification" status
    const btnTrack = document.getElementById('btnTrackOrder');
    if (btnTrack) btnTrack.click();
  };

  if (debugFilled) {
    const dummyImage = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='150' height='150'><rect width='150' height='150' fill='%23D4AF37'/><text x='15' y='80' fill='black' font-family='sans-serif' font-weight='bold'>VFS INVOICE PROOF</text></svg>";
    const dummyVideo = "data:video/mp4;base64,AAAAIGZ0eXBtcDQyAAAAAG1wNDJpc29tYXZjMQAAADhmdmVlAAAAAGhhbmRsAAAAAG1pbmYAAAAAZWxzdAAAAABzdGJsAAAAAG1kaWEAAAAAbWRoZAAAAAA=";
    setTimeout(async () => {
      await handleSuccess(dummyImage, dummyVideo);
    }, 800);
    return;
  }

  const invoiceFile = invoiceInput.files[0];
  const videoFile = videoInput.files[0];

  // Try Cloudinary if active
  if (window.VFS_CLOUD_ACTIVE && window.VFS_CONFIG.cloudinary && window.VFS_CONFIG.cloudinary.cloudName && !window.VFS_CONFIG.cloudinary.cloudName.startsWith("YOUR_")) {
    try {
      submitBtn.textContent = 'Uploading to Cloudinary...';
      const [invoiceURL, videoURL] = await Promise.all([
        window.uploadToCloudinary(invoiceFile),
        window.uploadToCloudinary(videoFile)
      ]);
      await handleSuccess(invoiceURL, videoURL);
    } catch(err) {
      console.error(err);
      toast('Cloudinary upload failed. Falling back to local storage.');
      // Fallback: convert files to Base64 in parallel using FileReader
      const readAsBase64 = (file) => new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      Promise.all([readAsBase64(invoiceFile), readAsBase64(videoFile)]).then(async ([invoiceB64, videoB64]) => {
        await handleSuccess(invoiceB64, videoB64);
      }).catch(e => {
        toast('Error processing attachments.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit Return Request';
      });
    }
    return;
  }
  
  // Standard LocalStorage base64 fallback
  const readAsBase64 = (file) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  
  Promise.all([readAsBase64(invoiceFile), readAsBase64(videoFile)]).then(async ([invoiceB64, videoB64]) => {
    await handleSuccess(invoiceB64, videoB64);
  }).catch(err => {
    console.error(err);
    toast('Error parsing files. Try smaller attachments.');
    submitBtn.disabled = false;
    submitBtn.textContent = 'Submit Return Request';
  });
}

window.autofillReturnProofs = function(e) {
  e.preventDefault();
  const form = document.getElementById('returnsSubmitForm');
  if (form) {
    form.dataset.debugFilled = "true";
    document.getElementById('retDefectDesc').value = "Scratched gold coating on the main celestial halo band mount.";
    toast("Demo return request details auto-filled! 🔄");
  }
};

// ── Lightbox Image Zoomer ──
(function setupZoomLightbox() {
  const lightbox = document.getElementById('zoomLightbox');
  const lightboxImg = document.getElementById('zoomLightboxImg');
  const closeBtn = document.getElementById('closeZoomLightbox');
  if (!lightbox || !lightboxImg) return;

  let isZoomed = false;
  let startX = 0, startY = 0;
  let translateX = 0, translateY = 0;
  let baseTranslateX = 0, baseTranslateY = 0;
  let dragging = false;

  function openZoom(src) {
    lightboxImg.src = src;
    isZoomed = false;
    translateX = 0;
    translateY = 0;
    baseTranslateX = 0;
    baseTranslateY = 0;
    lightboxImg.style.transition = 'none';
    lightboxImg.style.transform = `translate(0px, 0px) scale(1)`;
    lightboxImg.style.cursor = 'zoom-in';
    lightbox.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeZoom() {
    lightbox.classList.remove('active');
    document.body.style.overflow = 'hidden'; // Keep PDP overlay scrolling off
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', closeZoom);
  }
  lightbox.addEventListener('click', (e) => {
    if (e.target === lightbox || e.target === lightbox.querySelector('.zoom-lightbox-content')) {
      closeZoom();
    }
  });

  // Toggle Zoom on click
  lightboxImg.addEventListener('click', (e) => {
    e.stopPropagation();
    isZoomed = !isZoomed;
    lightboxImg.style.transition = 'transform 0.25s ease-out';
    if (isZoomed) {
      lightboxImg.style.transform = `translate(0px, 0px) scale(2.5)`;
      lightboxImg.style.cursor = 'zoom-out';
      translateX = 0;
      translateY = 0;
      baseTranslateX = 0;
      baseTranslateY = 0;
    } else {
      lightboxImg.style.transform = `translate(0px, 0px) scale(1)`;
      lightboxImg.style.cursor = 'zoom-in';
      translateX = 0;
      translateY = 0;
    }
  });

  // Drag to pan
  const onStart = (clientX, clientY) => {
    if (!isZoomed) return;
    dragging = true;
    startX = clientX;
    startY = clientY;
    baseTranslateX = translateX;
    baseTranslateY = translateY;
    lightboxImg.style.transition = 'none';
  };

  const onMove = (clientX, clientY) => {
    if (!dragging) return;
    const dx = clientX - startX;
    const dy = clientY - startY;
    translateX = baseTranslateX + dx;
    translateY = baseTranslateY + dy;
    
    // Bounds check to avoid dragging completely off screen
    const maxBound = window.innerHeight * 0.6;
    if (Math.abs(translateX) > maxBound) translateX = Math.sign(translateX) * maxBound;
    if (Math.abs(translateY) > maxBound) translateY = Math.sign(translateY) * maxBound;

    lightboxImg.style.transform = `translate(${translateX}px, ${translateY}px) scale(2.5)`;
  };

  const onEnd = () => {
    dragging = false;
  };

  // Bind Mouse Events
  lightboxImg.addEventListener('mousedown', (e) => {
    e.preventDefault();
    onStart(e.clientX, e.clientY);
    const onMouseMove = (ev) => onMove(ev.clientX, ev.clientY);
    const onMouseUp = () => {
      onEnd();
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  });

  // Bind Touch Events
  lightboxImg.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      onStart(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  lightboxImg.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1) {
      onMove(e.touches[0].clientX, e.touches[0].clientY);
    }
  }, { passive: true });

  lightboxImg.addEventListener('touchend', onEnd);

  // Expose function globally
  window.VFS_OPEN_IMAGE_ZOOM = openZoom;
})();

function setupShoppingMode() {
  const statusbar = $('#modeStatusBar');
  const label = $('#activeModeLabel');
  const switchBtn = $('#switchModeBtn');

  // Force wholesale mode in this file
  shoppingMode = 'wholesale';
  saveState();

  function showLockScreen(screenId) {
    const screens = ['royalScreenTerms', 'royalScreenAuth', 'royalScreenRegister', 'royalScreenUnlock'];
    screens.forEach(id => {
      const el = $('#' + id);
      if (el) el.style.display = (id === screenId) ? 'block' : 'none';
    });
  }

  function updateLockUI() {
    const overlay = $('#royalLockOverlay');
    if (!overlay) return;

    if (wholesaleUnlocked) {
      overlay.style.display = 'none';
      document.body.style.overflow = '';

      // Trigger Welcome Popup after payment unlock
      if (!localStorage.getItem('vfs_shown_wholesale_welcome') && wholesaleUser) {
        const welcomeModal = $('#royalWelcomeModal');
        if (welcomeModal) {
          welcomeModal.style.display = 'flex';

          const closeBtn = $('#closeRoyalWelcome');
          const claimBtn = $('#btnClaimRoyalWelcome');

          const hideWelcome = () => {
            welcomeModal.style.display = 'none';
            localStorage.setItem('vfs_shown_wholesale_welcome', 'true');
          };

          if (closeBtn) closeBtn.addEventListener('click', hideWelcome);
          if (claimBtn) claimBtn.addEventListener('click', hideWelcome);
        }
      }
    } else {
      localStorage.removeItem('vfs_shown_wholesale_welcome');
      overlay.style.display = 'flex';
      document.body.style.overflow = 'hidden';

      if (!wholesaleUser) {
        showLockScreen('royalScreenTerms');
      } else {
        const amount = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
        window._royalAdvanceAmount = amount; // used by Razorpay handler
        const labelEl = $('#royalPayAmountLabel');
        const subtextEl = $('#royalUnlockSubtext');
        const btnLabelEl = $('#royalBtnPayLabel');
        if (labelEl) labelEl.innerHTML = `₹${amount.toLocaleString('en-IN')}`;
        if (btnLabelEl) btnLabelEl.innerHTML = `₹${amount.toLocaleString('en-IN')}`;
        if (subtextEl) {
          subtextEl.innerHTML = `Pay ₹${amount.toLocaleString('en-IN')} portal fee to unlock wholesale prices.`;
        }
        showLockScreen('royalScreenUnlock');
      }
    }
  }

  window.VFS_UPDATE_LOCK_UI = updateLockUI;

  function updateModeUI() {
    if (statusbar) {
      statusbar.classList.add('premium-business-club');
      statusbar.querySelector('.mode-dot')?.classList.remove('wholesale-locked');
    }
    if (label) {
      label.innerHTML = wholesaleUnlocked
        ? `👑 Business Club Member (${wholesaleUser ? wholesaleUser.name : 'Reseller'}) 👑`
        : `Business Club (Locked) 🔒`;
    }
    if (switchBtn) {
      switchBtn.innerHTML = 'Switch to Retail Portal';
    }
  }

  updateModeUI();
  updateLockUI();

  // Exit/Cancel actions
  const exitToRetail = () => {
    shoppingMode = 'retail';
    saveState();
    window.location.href = 'index.html';
  };

  window.closeWholesaleLoginModal = function() {
    const lockOverlay = $('#royalLockOverlay');
    if (lockOverlay) lockOverlay.style.display = 'none';
    const loginModal = $('#wholesaleLoginModal');
    if (loginModal) loginModal.style.display = 'none';
    const unlockModal = $('#wholesaleUnlockModal');
    if (unlockModal) unlockModal.style.display = 'none';
    document.body.style.overflow = '';
    
    if (!wholesaleUnlocked) {
      exitToRetail();
    }
  };

  const cancelTerms = $('#royalBtnCancelTerms');
  if (cancelTerms) cancelTerms.addEventListener('click', exitToRetail);
  const cancelAuth = $('#royalBtnCancelAuth');
  if (cancelAuth) cancelAuth.addEventListener('click', () => showLockScreen('royalScreenTerms'));
  const cancelReg = $('#royalBtnCancelRegister');
  if (cancelReg) cancelReg.addEventListener('click', () => showLockScreen('royalScreenAuth'));
  const cancelUnlock = $('#royalBtnCancelUnlock');
  if (cancelUnlock) cancelUnlock.addEventListener('click', exitToRetail);

  // Terms and Conditions Accept
  const agreeTerms = $('#royalAgreeTerms');
  const btnAcceptTerms = $('#royalBtnAcceptTerms');
  if (agreeTerms && btnAcceptTerms) {
    agreeTerms.addEventListener('change', () => {
      if (agreeTerms.checked) {
        btnAcceptTerms.removeAttribute('disabled');
        btnAcceptTerms.style.opacity = '1';
        btnAcceptTerms.style.cursor = 'pointer';
      } else {
        btnAcceptTerms.setAttribute('disabled', 'true');
        btnAcceptTerms.style.opacity = '0.6';
        btnAcceptTerms.style.cursor = 'not-allowed';
      }
    });

    btnAcceptTerms.addEventListener('click', () => {
      if (agreeTerms.checked) {
        showLockScreen('royalScreenAuth');
      }
    });
  }

  // Google Authentication Trigger
  const royalBtnGoogleSignIn = $('#royalBtnGoogleSignIn');
  if (royalBtnGoogleSignIn) {
    royalBtnGoogleSignIn.addEventListener('click', async () => {
      const btn = royalBtnGoogleSignIn;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.style.opacity = '0.6';
      btn.style.cursor = 'not-allowed';

      try {
        const provider = new firebase.auth.GoogleAuthProvider();
        let result;
        try {
          result = await firebase.auth().signInWithPopup(provider);
        } catch (popupErr) {
          if (popupErr.code === 'auth/popup-blocked' || popupErr.code === 'auth/cancelled-popup-request' || popupErr.code === 'auth/popup-closed-by-user') {
            toast("Popup blocked. Redirecting to Google login...");
            await firebase.auth().signInWithRedirect(provider);
            return;
          } else {
            throw popupErr;
          }
        }

        if (!result || !result.user) return;
        const user = result.user;

        let userData = null;
        if (window.VFS_CLOUD_ACTIVE && window.db) {
          const doc = await window.db.collection('wholesale_users').doc(user.uid).get();
          if (doc.exists) {
            userData = doc.data();
          }
        } else {
          const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
          if (mockUsers[user.uid]) userData = mockUsers[user.uid];
        }

        if (userData) {
          wholesaleUser = userData;
          wholesaleUnlocked = userData.unlocked === true;
          saveState();
          updateModeUI();
          updateLockUI();
          renderProducts(null);
          if (wholesaleUnlocked) {
            toast(`Welcome back, ${wholesaleUser.name}!`);
          }
        } else {
          tempPhone = user.phoneNumber || '';
          if ($('#royalRegName')) $('#royalRegName').value = user.displayName || '';
          if ($('#royalRegPhone')) $('#royalRegPhone').value = tempPhone;
          window._googleUser = user;
          showLockScreen('royalScreenRegister');
        }
      } catch (err) {
        console.error("Google Sign-In failed:", err);
        toast("Sign in failed: " + err.message);
      } finally {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
      }
    });
  }

  // Complete Registration Form
  const registerUserHandler = async (name, business, phoneVal, address) => {
    if (!name || !business || !phoneVal || !address) {
      toast('Please fill all fields');
      return false;
    }
    if (phoneVal.length !== 10) {
      toast('Enter a valid 10-digit WhatsApp number');
      return false;
    }

    const googleUser = window._googleUser;
    const uid = googleUser ? googleUser.uid : ('phone-' + phoneVal);
    const email = googleUser ? googleUser.email : (localStorage.getItem('vfs_customer_email') || '');

    // Save to localStorage for instant wallet & payment lookup
    localStorage.setItem('vfs_customer_phone', phoneVal);
    localStorage.setItem('vfs_customer_name', name);
    localStorage.setItem('vfs_business_name', business);
    localStorage.setItem('vfs_customer_address', address);
    if (email) localStorage.setItem('vfs_customer_email', email);

    wholesaleUser = {
      uid: uid,
      email: email,
      phone: phoneVal,
      name: name,
      businessName: business,
      shopName: business,
      address: address,
      unlocked: false,
      paymentStatus: 'none',
      registeredAt: Date.now(),
      ordersCount: 0
    };

    if (window.VFS_CLOUD_ACTIVE && window.db) {
      try {
        await window.db.collection('wholesale_users').doc(phoneVal).set(wholesaleUser, { merge: true });
        if (uid !== phoneVal) {
          await window.db.collection('wholesale_users').doc(uid).set(wholesaleUser, { merge: true });
        }
      } catch (err) {
        console.error("Firestore save failed:", err);
      }
    }

    const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
    mockUsers[uid] = wholesaleUser;
    mockUsers[phoneVal] = wholesaleUser;
    localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));

    saveState();
    updateModeUI();
    updateLockUI();
    renderProducts(null);
    toast('Registration completed!');
    return true;
  };

  const royalBtnReg = $('#royalBtnRegister');
  if (royalBtnReg) {
    royalBtnReg.addEventListener('click', async () => {
      const name = $('#royalRegName').value.trim();
      const business = $('#royalRegShop').value.trim();
      const phoneVal = $('#royalRegPhone').value.trim().replace(/\D/g, '');
      const address = $('#royalRegAddress').value.trim();
      await registerUserHandler(name, business, phoneVal, address);
    });
  }

  const btnRegUser = $('#btnRegisterUser');
  if (btnRegUser) {
    btnRegUser.addEventListener('click', async () => {
      const name = $('#regNameInput').value.trim();
      const business = $('#regBusinessInput').value.trim();
      const phoneVal = $('#regPhoneInput').value.trim().replace(/\D/g, '');
      const address = $('#regAddressInput').value.trim();
      const ok = await registerUserHandler(name, business, phoneVal, address);
      if (ok) {
        const wholesaleLoginModal = $('#wholesaleLoginModal');
        if (wholesaleLoginModal) wholesaleLoginModal.classList.remove('active');
        if ($('#loginStepPhone')) $('#loginStepPhone').style.display = 'block';
        if ($('#loginStepRegister')) $('#loginStepRegister').style.display = 'none';
        const fee = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
        window.triggerRazorpayUnlock(fee);
      }
    });
  }

  // Razorpay Secure Membership Advance Payment Flow
  const rzpPayBtn = $('#royalBtnRazorpayPay');
  if (rzpPayBtn) {
    rzpPayBtn.addEventListener('click', async () => {
      if (!wholesaleUser) {
        toast("Error: wholesale user not logged in");
        return;
      }

      rzpPayBtn.disabled = true;
      const originalText = rzpPayBtn.innerHTML;
      rzpPayBtn.innerHTML = 'Initializing Secure Payment...';

      try {
        const scriptLoaded = await loadRazorpayScript();
        if (!scriptLoaded || typeof window.Razorpay === 'undefined') {
          alert("Failed to load Razorpay Secure Payment SDK. Please ensure you are not using an ad-blocker or brave shields blocking payment domains.");
          rzpPayBtn.disabled = false;
          rzpPayBtn.innerHTML = originalText;
          return;
        }

        const configKeyId = window.VFS_CONFIG?.razorpay?.keyId;

        const advanceAmount = window._royalAdvanceAmount || 1000;
        const createRes = await fetch('/api/create-razorpay-order', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            amount: advanceAmount,
            receipt: `membership_${wholesaleUser.uid}`
          })
        });

        if (!createRes.ok) {
          const errData = await createRes.json();
          throw new Error(errData.error || 'Failed to initiate Razorpay transaction');
        }

        const rzpOrder = await createRes.json();
        const finalKeyId = rzpOrder.keyId || configKeyId;

        if (!finalKeyId || finalKeyId.startsWith("YOUR_")) {
          alert("Razorpay is not fully configured yet. Please configure the Key ID in Vercel environment variables.");
          rzpPayBtn.disabled = false;
          rzpPayBtn.innerHTML = originalText;
          return;
        }

        // 2. Configure Razorpay options
        const options = {
          key: finalKeyId,
          amount: rzpOrder.amount,
          currency: rzpOrder.currency,
          name: "VFS Jewels",
          description: "Membership Security Advance (Refundable)",
          order_id: rzpOrder.id,
          handler: async function (response) {
            rzpPayBtn.innerHTML = 'Verifying Payment...';
            try {
              // 3. Verify Payment Signature & Auto-unlock in Firestore
              const cleanPhone = (wholesaleUser.phone || localStorage.getItem('vfs_customer_phone') || '').replace(/\D/g, '').slice(-10);
              const paidUnlockFee = advanceAmount || 1000;
              const verifyRes = await fetch('/api/verify-razorpay-payment', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                  purpose: 'wholesale_unlock',
                  phone: cleanPhone
                })
              });

              if (!verifyRes.ok) {
                const verifyErr = await verifyRes.json();
                throw new Error(verifyErr.error || 'Payment signature verification failed');
              }

              const verifyData = await verifyRes.json();
              if (verifyData.verified) {
                rzpPayBtn.innerHTML = 'Unlocking Membership...';
                
                // Unlock membership & credit fee to customer wallet
                const paidUnlockFee = Number(verifyData.amount) || advanceAmount || 1000;
                wholesaleUser.paymentStatus = 'paid';
                wholesaleUser.unlocked = true;
                wholesaleUser.advancePaid = (wholesaleUser.advancePaid || 0) + paidUnlockFee;
                wholesaleUser.razorpayPaymentId = response.razorpay_payment_id;
                wholesaleUnlocked = true; // ← critical: update module-level flag

                // ── AUTOMATIC WALLET CREDIT FOR MOBILE NUMBER ──
                const cleanPhone = (wholesaleUser.phone || '').replace(/\D/g, '');
                let newWalletBal = paidUnlockFee;
                if (cleanPhone && cleanPhone.length === 10 && window.VFS_DB && window.VFS_DB.getCustomerWalletBalance) {
                  try {
                    const currentBal = await window.VFS_DB.getCustomerWalletBalance(cleanPhone);
                    newWalletBal = currentBal + paidUnlockFee;
                    await window.VFS_DB.saveWalletBalance(cleanPhone, newWalletBal);
                    console.log(`🎁 Automatically credited ₹${paidUnlockFee} to wallet for mobile ${cleanPhone}. New balance: ₹${newWalletBal}`);
                  } catch (wErr) {
                    console.error("Wallet credit error:", wErr);
                  }
                }
                wholesaleUser.walletBalance = newWalletBal;

                if (window.VFS_CLOUD_ACTIVE && window.db) {
                  const paidPayload = {
                    paymentStatus: 'paid',
                    unlocked: true,
                    advancePaid: wholesaleUser.advancePaid || paidUnlockFee,
                    walletBalance: newWalletBal,
                    razorpayPaymentId: response.razorpay_payment_id || '',
                    razorpayOrderId: response.razorpay_order_id || '',
                    paidAt: Date.now(),
                    unlockedAt: Date.now(),
                    phone: cleanPhone || wholesaleUser.phone
                  };
                  const docKeys = new Set();
                  if (wholesaleUser.uid) docKeys.add(wholesaleUser.uid);
                  if (cleanPhone && cleanPhone.length === 10) {
                    docKeys.add(cleanPhone);
                    docKeys.add('phone_' + cleanPhone);
                    docKeys.add('91' + cleanPhone);
                    docKeys.add('phone-' + cleanPhone);
                  }
                  await Promise.all(Array.from(docKeys).map(k => 
                    window.db.collection('wholesale_users').doc(k).set(paidPayload, { merge: true }).catch(err => console.warn("Firestore wholesale payment sync note:", k, err))
                  ));
                }

                const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
                mockUsers[wholesaleUser.uid] = wholesaleUser;
                if (cleanPhone && cleanPhone.length === 10) {
                  mockUsers[cleanPhone] = wholesaleUser;
                  mockUsers['phone_' + cleanPhone] = wholesaleUser;
                  mockUsers['91' + cleanPhone] = wholesaleUser;
                  mockUsers['phone-' + cleanPhone] = wholesaleUser;
                }
                localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));
                localStorage.setItem('vfs_wholesale_unlocked', 'true');
                localStorage.setItem('vfs_wholesale_paid', 'true');
                localStorage.setItem('vfs_wholesale_unlocked_date', new Date().toISOString());
                localStorage.setItem('vfs_customer_phone', cleanPhone || wholesaleUser.phone);
                localStorage.setItem('vfs_user_mode', 'wholesale');
                localStorage.setItem('vfs_shopping_mode', 'wholesale');
                saveState();

                // ── SEND AUTOMATED WHATSAPP WELCOME MESSAGE ──
                try {
                  fetch('/api/send-wholesale-welcome', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      name: wholesaleUser.name || 'Reseller',
                      businessName: wholesaleUser.shopName || wholesaleUser.businessName || '',
                      phone: wholesaleUser.phone,
                      razorpay_order_id: response.razorpay_order_id,
                      razorpay_payment_id: response.razorpay_payment_id,
                      razorpay_signature: response.razorpay_signature
                    })
                  }).then(r => r.json()).then(res => {
                    console.log('✅ Wholesale Welcome WhatsApp sent:', res);
                  }).catch(err => console.warn('WhatsApp welcome notification warning:', err));
                } catch(e) {}

                alert(`🎉 Payment successful! Your Business Club membership has been activated, wholesale prices are unlocked, and ₹${paidUnlockFee} has been automatically credited to your wallet (+91 ${cleanPhone})!`);
                
                // Close the lock overlay using the CORRECT element ID
                const lockOverlay = $('#royalLockOverlay');
                if (lockOverlay) lockOverlay.style.display = 'none';
                document.body.style.overflow = '';
                
                // Update views — updateLockUI will now see wholesaleUnlocked=true and hide the overlay
                updateModeUI();
                updateLockUI();
                renderProducts(null);
              } else {
                alert("Payment verification failed. Please contact support.");
              }
            } catch (e) {
              console.error("Signature verification error:", e);
              alert("Error verifying payment signature: " + e.message);
            } finally {
              rzpPayBtn.disabled = false;
              rzpPayBtn.innerHTML = originalText;
            }
          },
          prefill: {
            name: wholesaleUser.name,
            contact: wholesaleUser.phone
          },
          theme: {
            color: "#D4AF37"
          },
          modal: {
            ondismiss: function () {
              rzpPayBtn.disabled = false;
              rzpPayBtn.innerHTML = originalText;
            }
          }
        };

        const rzp = new Razorpay(options);
        rzp.open();

      } catch (err) {
        console.error("Razorpay initiation failed:", err);
        alert("Payment setup error: " + err.message);
        rzpPayBtn.disabled = false;
        rzpPayBtn.innerHTML = originalText;
      }
    });
  }

  if (switchBtn) {
    switchBtn.addEventListener('click', exitToRetail);
  }
}

function setupBirthdayCircle() {
  const bdayForm = $('#birthdayForm');
  const bdayInputPhone = $('#bdayInputPhone');
  const bdayInputDate = $('#bdayInputDate');
  const bdayResultText = $('#bdayResultText');
  const bdayCelebrationModal = $('#birthdayCelebrationModal');
  const closeBdayCeleb = $('#closeBdayCeleb');
  const btnClaimBday = $('#btnClaimBday');

  if (bdayForm) {
    bdayForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const phone = bdayInputPhone.value.trim();
      const cleanPhone = phone.replace(/\D/g, '').slice(-10);
      if (cleanPhone.length !== 10) {
        toast('Please enter a valid 10-digit mobile number');
        return;
      }
      
      const dateVal = bdayInputDate.value;
      if (!dateVal) return;

      const isBdayToday = isTodayBirthday(dateVal);

      // CHECK if birthday already registered (Firestore-backed lock)
      const existing = await window.VFS_DB.getBirthday(cleanPhone);
      if (existing) {
        const checkBdayStr = existing.birthday;
        const checkBdayToday = isTodayBirthday(checkBdayStr);
        
        if (checkBdayToday) {
          localStorage.setItem(`vfs_bday_coupon_unlocked_${cleanPhone}`, 'true');
          bdayResultText.innerHTML = `🎂 Happy Birthday! 🎉 Your BDAY3 coupon is unlocked.`;
          bdayResultText.style.color = '#2ecc71';
          bdayResultText.style.display = 'block';
          
          if (bdayCelebrationModal) {
            bdayCelebrationModal.classList.add('active');
            document.body.style.overflow = 'hidden';
          }
        } else {
          localStorage.removeItem(`vfs_bday_coupon_unlocked_${cleanPhone}`);
          bdayResultText.innerHTML = `🎂 Birthday already registered for this number! You will receive a surprise coupon on your birthday (${formatBdayDate(checkBdayStr)}).`;
          bdayResultText.style.color = '#e67e22';
          bdayResultText.style.display = 'block';
        }
        return;
      }

      // Save to Firestore (locks birthday permanently)
      const bdayData = { phone: cleanPhone, birthday: dateVal, registeredAt: Date.now() };
      await window.VFS_DB.saveBirthday(cleanPhone, bdayData);

      // Also save locally for coupon access
      localStorage.setItem(`vfs_birthday_phone_${cleanPhone}`, dateVal);

      if (isBdayToday) {
        localStorage.setItem(`vfs_bday_coupon_unlocked_${cleanPhone}`, 'true');
        bdayResultText.innerHTML = `🎂 Happy Birthday! 🎉 Coupon code BDAY3 has been unlocked for phone: ${cleanPhone}`;
        bdayResultText.style.color = '#2ecc71';
        bdayResultText.style.display = 'block';
        bdayForm.reset();

        // Trigger Happy Birthday Celebration Modal immediately!
        if (bdayCelebrationModal) {
          bdayCelebrationModal.classList.add('active');
          document.body.style.overflow = 'hidden';
        }
      } else {
        localStorage.removeItem(`vfs_bday_coupon_unlocked_${cleanPhone}`);
        bdayResultText.innerHTML = `🎁 Successfully joined the Birthday Circle! You will receive a surprise coupon on your birthday (${formatBdayDate(dateVal)}).`;
        bdayResultText.style.color = '#2ecc71';
        bdayResultText.style.display = 'block';
        bdayForm.reset();
      }
    });
  }

  const closeCeleb = () => {
    if (bdayCelebrationModal) {
      bdayCelebrationModal.classList.remove('active');
      document.body.style.overflow = '';
    }
  };

  if (closeBdayCeleb) {
    closeBdayCeleb.addEventListener('click', closeCeleb);
  }
  if (btnClaimBday) {
    btnClaimBday.addEventListener('click', closeCeleb);
  }
}

// ── Product Shelves: New Arrivals / Best Sellers / Sale ──
async function renderProductShelves() {
  const catalog = getFullCatalog().filter(isProductVisible);
  const now = Date.now();

  function shelfCard(p, badge) {
    const wsPrice = getWholesalePrice(p);
    const retailMrp = p.mrp || Math.round(wsPrice * 2.5);
    const isOOS = getStockForProduct(p) <= 0;
    const badgeHtml = isOOS 
      ? `<span class="sale-ribbon" style="background:#ff3b30;color:#fff;font-weight:800;">Out of Stock</span>`
      : (badge ? `<span class="sale-ribbon">${badge}</span>` : '');
    return `
      <div class="p-card" style="cursor:pointer;position:relative;" onclick="openPDP(${p.id})">
        ${badgeHtml}
        <div class="p-img">
          <img src="${clOpt(p.img, 300)}" alt="${p.name}" loading="lazy" style="width:100%;height:220px;object-fit:contain;background:#fafafa;border-radius:8px 8px 0 0;">
        </div>
        <div class="p-info" style="padding:10px 8px;">
          <div class="p-meta" style="font-size:1.1rem;color:#888;">${p.meta || ''}</div>
          <div class="p-name" style="font-size:1.3rem;font-weight:700;margin:3px 0;">${p.name}</div>
          <div class="p-prices" style="font-size:1.4rem;font-weight:700;color:var(--color-primary);display:flex;align-items:center;gap:6px;">
            <span>${fmt(wsPrice)}</span>
            <span style="text-decoration:line-through;color:#aaa;font-size:1.1rem;font-weight:400;">${fmt(retailMrp)}</span>
          </div>
        </div>
      </div>`;
  }

  // 1. NEW ARRIVALS: newest 8 products by createdAt
  const newArrivalsSection = $('#shelfNewArrivals');
  const newArrivalsGrid = $('#shelfNewArrivalsGrid');
  if (newArrivalsSection && newArrivalsGrid) {
    const sorted = [...catalog]
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 8);
    if (sorted.length > 0) {
      newArrivalsGrid.innerHTML = sorted.map(p => shelfCard(p, 'New')).join('');
      newArrivalsSection.style.display = 'block';
    }
  }

  // 2. BEST SELLERS: products with most completed orders
  const bestSellersSection = $('#shelfBestSellers');
  const bestSellersGrid = $('#shelfBestSellersGrid');
  if (bestSellersSection && bestSellersGrid) {
    try {
      const orders = await window.VFS_DB.getOrders();
      const completedOrders = orders.filter(o => ['paid', 'dispatched', 'delivered', 'completed'].includes(o.status));
      const saleCounts = {};
      completedOrders.forEach(o => {
        (o.items || []).forEach(item => {
          saleCounts[item.id] = (saleCounts[item.id] || 0) + (item.qty || 1);
        });
      });
      const topIds = Object.entries(saleCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([id]) => Number(id));
      const topProducts = topIds
        .map(id => catalog.find(p => p.id === id))
        .filter(Boolean);
      
      const displayProducts = topProducts.length > 0 ? topProducts : catalog.slice(0, 8);
      if (displayProducts.length > 0) {
        bestSellersGrid.innerHTML = displayProducts.map(p => shelfCard(p, '🏆')).join('');
        bestSellersSection.style.display = 'block';
      }
    } catch(e) {
      console.error("Failed to load best sellers:", e);
    }
  }

  // 3. SALE: products with 50% decay badge
  const saleSection = $('#shelfSale');
  const saleGrid = $('#shelfSaleGrid');
  if (saleSection && saleGrid) {
    const saleProducts = catalog
      .filter(p => {
        const info = getRetailPriceInfo(p);
        return info && info.badge === '50% OFF';
      })
      .slice(0, 8);
    if (saleProducts.length > 0) {
      saleGrid.innerHTML = saleProducts.map(p => shelfCard(p, '50% OFF')).join('');
      saleSection.style.display = 'block';
    }
  }
}

// ── PDF Invoice Download (using html2pdf.js) ──
window.downloadInvoicePDF = async function(order) {
  if (!order) return;

  toast("Generating invoice PDF... 📄");

  // Create invisible wrapper container to force layout painting
  const wrapper = document.createElement('div');
  wrapper.style.position = 'absolute';
  wrapper.style.top = '0';
  wrapper.style.left = '-9999px';
  wrapper.style.width = '750px';
  wrapper.style.height = 'auto';
  wrapper.style.overflow = 'visible';
  wrapper.style.zIndex = '-9999';
  wrapper.style.pointerEvents = 'none';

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

  // Calculate totals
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
  const gstInclusiveAmt = gstAmt || Math.round((subtotal || 0) * 0.03 / 1.03);
  totalsHtml += `
    <tr>
      <td style="padding: 4px 0; color: #555555; font-size: 8.5pt;">GST 3% (Inclusive):</td>
      <td style="text-align: right; font-weight: 600; padding: 4px 0; color: #555555; font-size: 8.5pt;">${fmt(gstInclusiveAmt)} (Included)</td>
    </tr>
  `;
  if (couponAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: green;">Coupon Discount (${order.couponCode || ''}):</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(couponAmt)}</td>
      </tr>
    `;
  }
  if (waReferralAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: green;">WhatsApp Referral (1%):</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(waReferralAmt)}</td>
      </tr>
    `;
  }
  if (advanceAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: green;">Advance Deducted:</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(advanceAmt)}</td>
      </tr>
    `;
  }
  if (walletAmt) {
    totalsHtml += `
      <tr>
        <td style="padding: 4px 0; color: green;">Wallet Discount:</td>
        <td style="text-align: right; font-weight: 700; padding: 4px 0; color: green;">-${fmt(walletAmt)}</td>
      </tr>
    `;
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
          <h2 style="color: #D4AF37; text-transform: uppercase; font-size: 16px; margin: 0 0 6px 0;">INVOICE</h2>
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
          <strong>${order.name}</strong><br>
          Address: ${order.address}<br>
          City: ${order.city} - ${order.pincode}<br>
          Phone: +91 ${order.phone}
          ${order.gstin ? `<br>GSTIN: ${order.gstin}` : ''}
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
      
      ${order.trackingId ? `
        <div style="text-align: center; margin: 25px 0; color: #000000;">
          <p style="font-size: 8pt; color: #666666; margin: 0 0 6px 0;">Shipping Partner: <strong>${order.carrier}</strong></p>
          <div style="display: inline-flex; height: 35px; align-items: stretch; width: 180px;">
            ${Array.from({length: 34}).map(() => {
              const width = [1, 2, 3][Math.floor(Math.random() * 3)];
              const space = [1, 2][Math.floor(Math.random() * 2)];
              return `<div style="background:#000000;width:${width}px;margin-right:${space}px;height:100%"></div>`;
            }).join('')}
          </div>
          <div style="font-family: monospace; font-size: 9pt; letter-spacing: 5px; margin-top: 6px; color: #000000;">${order.trackingId}</div>
        </div>
      ` : ''}
      
      <div style="text-align: center; font-size: 8.5pt; color: #777777; margin-top: 40px; border-top: 1px dashed #dddddd; padding-top: 15px;">
        <p style="margin: 0 0 4px 0;">This is a computer-generated invoice. No signature required.</p>
        <p style="margin: 0; font-weight: 700; color: #000000;">Thank you for your business! VFS Jewellery Sowcarpet</p>
      </div>
    </div>
  `;
  
  wrapper.appendChild(tempDiv);
  document.body.appendChild(wrapper);
  
  const opt = {
    margin:       [0.4, 0.4],
    filename:     `VFS_Invoice_${order.id.replace('#', '')}.pdf`,
    image:        { type: 'jpeg', quality: 0.98 },
    html2canvas:  { scale: 2, useCORS: true, scrollY: 0, scrollX: 0 },
    jsPDF:        { unit: 'in', format: 'letter', orientation: 'portrait' }
  };
  
  html2pdf().set(opt).from(tempDiv).save().then(() => {
    wrapper.remove();
    toast(`PDF invoice downloaded! 📄`);
  }).catch(err => {
    console.error("PDF generation error:", err);
    wrapper.remove();
    alert("PDF generation failed: " + err.message);
  });
};

// Make PDF function globally accessible
window.downloadInvoicePDF = downloadInvoicePDF;


/* ===== FEATURE EXTENSIONS: THEME, WELCOME MODAL, KEYBOARD NAV, SLOT BOOKING ===== */

function initThemeToggle() {
  const savedTheme = localStorage.getItem('vfs_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  if (typeof updateThemeElements === 'function') updateThemeElements(savedTheme);
}

// ── Wholesale Phone Entry (skip Google auth → go directly to phone+payment) ──
window._showWholesalePhoneEntry = function() {
  // Close any open modals first
  const termsModal = document.getElementById('wholesaleTermsModal');
  const welcomeModal = document.getElementById('welcomeModeModal');
  if (termsModal) termsModal.classList.remove('active');
  if (welcomeModal) { welcomeModal.style.display = 'none'; welcomeModal.classList.remove('active'); }

  // Show login modal with ONLY the registration/phone form (skip Google)
  const loginModal = document.getElementById('wholesaleLoginModal');
  const loginStepPhone = document.getElementById('loginStepPhone');
  const loginStepRegister = document.getElementById('loginStepRegister');

  if (loginModal) {
    // Hide Google sign-in button step, show registration form directly
    if (loginStepPhone) loginStepPhone.style.display = 'none';
    if (loginStepRegister) loginStepRegister.style.display = 'block';
    loginModal.style.display = 'flex';
    loginModal.classList.add('active');
    document.body.style.overflow = 'hidden';

    // Pre-fill name if stored
    const savedName = localStorage.getItem('vfs_customer_name') || '';
    const savedPhone = localStorage.getItem('vfs_customer_phone') || '';
    const nameInp = document.getElementById('regNameInput');
    const phoneInp = document.getElementById('regPhoneInput');
    if (nameInp && savedName) nameInp.value = savedName;
    if (phoneInp && savedPhone) phoneInp.value = savedPhone;
  } else {
    // Fallback: go directly to unlock modal
    window.openWholesaleUnlockModal();
  }
};

// ── Complete 3-Step Wholesale Membership Funnel ──

function openWholesaleFunnel() {
  const welcomeModal = document.getElementById('welcomeModeModal');
  if (welcomeModal) welcomeModal.style.display = 'none';

  // If already unlocked, switch directly
  if (typeof wholesaleUnlocked !== 'undefined' && wholesaleUnlocked) {
    switchModeSeamlessly('wholesale');
    return;
  }

  // Step 1: Open Wholesale Terms Modal
  const termsModal = document.getElementById('wholesaleTermsModal');
  if (termsModal) {
    termsModal.classList.add('active');
  } else {
    openWholesaleLoginModal();
  }
}

// (Unified window.openWholesaleLoginModal / openWholesaleUnlockModal / completeWholesaleUnlock defined below)

function switchModeSeamlessly(targetMode) {
  if (typeof shoppingMode !== 'undefined') {
    shoppingMode = targetMode;
  }
  localStorage.setItem('vfs_user_mode', targetMode);
  localStorage.setItem('vfs_shopping_mode', targetMode);
  document.documentElement.setAttribute('data-shopping-mode', targetMode);
  
  const welcomeModal = document.getElementById('welcomeModeModal');
  if (welcomeModal) welcomeModal.style.display = 'none';
  
  const termsModal = document.getElementById('wholesaleTermsModal');
  const loginModal = document.getElementById('wholesaleLoginModal');
  const unlockModal = document.getElementById('wholesaleUnlockModal');

  if (termsModal) termsModal.classList.remove('active');
  if (loginModal) loginModal.classList.remove('active');
  if (unlockModal) unlockModal.classList.remove('active');
  
  if (typeof renderProducts === 'function') {
    try { renderProducts(null); } catch (e) {}
  }
  if (typeof renderCart === 'function') {
    try { renderCart(); } catch (e) {}
  }
  
  const modeBadge = document.getElementById('activeModeLabel');
  if (modeBadge) {
    modeBadge.textContent = targetMode === 'wholesale' ? 'Wholesale (Reseller Rates)' : 'Retail (Personal Use)';
  }
  
  if (typeof toast === 'function' && targetMode === 'retail') {
    toast('Retail Store Active 🛍️');
  }
}


/* ============================================================
   UNIFIED VFS MODALS, THEME & WALLET SYSTEM
   ============================================================ */

// 1. Theme (Dark Mode) Handler & UI Synchronizer
function updateThemeElements(theme) {
  document.querySelectorAll('#themeToggleBtn, .theme-toggle-btn').forEach(btn => {
    btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode');
    btn.setAttribute('title', theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode');
  });
}

window.toggleTheme = function() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('vfs_theme', next);
  updateThemeElements(next);
  if (typeof toast === 'function') {
    toast(next === 'dark' ? '🌙 Dark Mode Activated' : '☀️ Light Mode Activated');
  }
};

function initThemeFromStorage() {
  const savedTheme = localStorage.getItem('vfs_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeElements(savedTheme);
}
initThemeFromStorage();

// 2. VFS Wallet Modal Handler
window.openWalletModalFunc = async function() {
  const modal = document.getElementById('walletModal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    
    // Refresh balance display if logged in phone exists
    const phone = localStorage.getItem('vfs_customer_phone');
    if (phone && window.VFS_DB && window.VFS_DB.getCustomerWalletBalance) {
      try {
        const bal = await window.VFS_DB.getCustomerWalletBalance(phone);
        const balDisp = document.getElementById('walletBalanceDisplay');
        const phoneDisp = document.getElementById('walletUserPhoneDisplay');
        const loggedOutView = document.getElementById('walletViewLoggedOut');
        const loggedInView = document.getElementById('walletViewLoggedIn');
        
        if (balDisp) balDisp.textContent = '₹' + (Number(bal) || 0).toLocaleString('en-IN', {minimumFractionDigits:2});
        if (phoneDisp) phoneDisp.textContent = 'Phone: +91 ' + phone;
        if (loggedOutView) loggedOutView.style.display = 'none';
        if (loggedInView) loggedInView.style.display = 'block';
      } catch(e) {
        console.warn("Wallet balance fetch note:", e);
      }
    }
  }
};

window.closeWalletModalFunc = function() {
  const modal = document.getElementById('walletModal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active');
  }
  document.body.style.overflow = '';
};

// 3. Welcome Mode Modal (Wholesale vs Retail)
window.openWelcomeModeModal = function() {
  const modal = document.getElementById('welcomeModeModal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
};

window.closeWelcomeModeModal = function() {
  const modal = document.getElementById('welcomeModeModal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active');
  }
  document.body.style.overflow = '';
};

// 4. Wholesale Login Modal (Google Auth & Mobile Reg)
window.openWholesaleLoginModal = function() {
  window.closeWelcomeModeModal();
  const termsModal = document.getElementById('wholesaleTermsModal');
  if (termsModal) termsModal.classList.remove('active');

  const loginModal = document.getElementById('wholesaleLoginModal');
  if (loginModal) {
    const loginStepPhone = document.getElementById('loginStepPhone');
    const loginStepRegister = document.getElementById('loginStepRegister');
    if (loginStepPhone) loginStepPhone.style.display = 'block';
    if (loginStepRegister) loginStepRegister.style.display = 'none';
    loginModal.style.display = 'flex';
    loginModal.classList.add('active');
    document.body.style.overflow = 'hidden';
  } else {
    window.openWholesaleUnlockModal();
  }
};

window.closeWholesaleLoginModal = function() {
  const loginModal = document.getElementById('wholesaleLoginModal');
  if (loginModal) {
    loginModal.style.display = 'none';
    loginModal.classList.remove('active');
  }
  document.body.style.overflow = '';
};

// 5. Wholesale Advance Unlock Modal (₹1 Razorpay)
window.openWholesaleUnlockModal = function() {
  window.closeWholesaleLoginModal();
  window.closeWelcomeModeModal();
  
  const unlockModal = document.getElementById('wholesaleUnlockModal');
  const royalScreenUnlock = document.getElementById('royalScreenUnlock');
  
  if (unlockModal) {
    const unlockAmountLabel = document.getElementById('unlockAmountLabel');
    const unlockPriceText = document.getElementById('unlockPriceText');
    const fee = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
    if (unlockAmountLabel) unlockAmountLabel.innerHTML = `₹${fee.toLocaleString('en-IN')}`;
    if (unlockPriceText) unlockPriceText.innerHTML = `Pay ₹${fee.toLocaleString('en-IN')} portal fee to unlock wholesale prices.`;
    unlockModal.style.display = 'flex';
    unlockModal.classList.add('active');
    document.body.style.overflow = 'hidden';
  } else if (royalScreenUnlock) {
    royalScreenUnlock.style.display = 'block';
  } else {
    window.completeWholesaleUnlock();
  }
};

window.completeWholesaleUnlock = function() {
  const unlockModal = document.getElementById('wholesaleUnlockModal');
  if (unlockModal) {
    unlockModal.style.display = 'none';
    unlockModal.classList.remove('active');
  }
  document.body.style.overflow = '';
  
  if (typeof wholesaleUnlocked !== 'undefined') {
    wholesaleUnlocked = true;
  }
  localStorage.setItem('vfs_wholesale_unlocked', 'true');
  localStorage.setItem('vfs_user_mode', 'wholesale');
  localStorage.setItem('vfs_shopping_mode', 'wholesale');
  document.documentElement.setAttribute('data-shopping-mode', 'wholesale');
  
  if (typeof switchModeSeamlessly === 'function') {
    switchModeSeamlessly('wholesale');
  }
  
  if (typeof toast === 'function') {
    toast('🎉 Wholesale Portal Unlocked! Welcome Reseller.');
  }
};

// 6. Google Sign In Handler
window.handleUniversalGoogleSignIn = async function() {
  const btnGSign = document.getElementById('btnGoogleSignIn');
  if (btnGSign) { btnGSign.disabled = true; btnGSign.querySelector('span') && (btnGSign.querySelector('span').textContent = 'Signing in...'); }
  try {
    if (window.VFS_CLOUD_ACTIVE && window.firebase && firebase.auth) {
      const provider = new firebase.auth.GoogleAuthProvider();
      const result = await firebase.auth().signInWithPopup(provider);
      const user = result.user;
      const userPhone = user.phoneNumber ? user.phoneNumber.replace(/\D/g, '').replace(/^91/, '') : '';
      const userName = user.displayName || '';
      const userEmail = user.email || '';
      
      window._googleUser = {
        uid: user.uid,
        name: userName,
        email: userEmail
      };

      if (userPhone && userPhone.length === 10) localStorage.setItem('vfs_customer_phone', userPhone);
      if (userEmail) localStorage.setItem('vfs_customer_email', userEmail);
      if (userName) localStorage.setItem('vfs_customer_name', userName);

      // Pre-fill registration form with Google data
      const nameInp = document.getElementById('regNameInput');
      const phoneInp = document.getElementById('regPhoneInput');
      if (nameInp && userName) nameInp.value = userName;
      if (phoneInp && userPhone) phoneInp.value = userPhone;
      
      // Show registration step (business details & WhatsApp phone)
      const s1 = document.getElementById('loginStepPhone');
      const s2 = document.getElementById('loginStepRegister');
      if (s1) s1.style.display = 'none';
      if (s2) s2.style.display = 'block';
      if (phoneInp) phoneInp.focus();
      
      if (typeof toast === 'function') toast('Google sign-in successful! Please enter your WhatsApp number & business details.');
    } else {
      throw new Error('Firebase unavailable');
    }
  } catch(err) {
    console.warn('Google Auth notice:', err);
    // On failure: show registration form directly (no ugly prompt)
    const s1 = document.getElementById('loginStepPhone');
    const s2 = document.getElementById('loginStepRegister');
    if (s1) s1.style.display = 'none';
    if (s2) s2.style.display = 'block';
    if (typeof toast === 'function') toast('Please enter your details to continue.');
  } finally {
    if (btnGSign) { btnGSign.disabled = false; if (btnGSign.querySelector('span')) btnGSign.querySelector('span').textContent = 'Continue with Google'; }
  }
};

// 7. Razorpay Membership Advance Payment SDK Trigger
window.triggerRazorpayUnlock = async function(amt) {
  try {
    const defaultFee = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
    let numAmt = (amt !== undefined && amt !== null && Number(amt) > 1) ? Number(amt) : defaultFee;
    if (!numAmt || isNaN(numAmt) || numAmt <= 0) {
      numAmt = defaultFee;
    }

    if (typeof toast === 'function') toast(`Opening Razorpay Secure Payment for ₹${numAmt.toLocaleString('en-IN')}... 💳`);

    if (typeof window.Razorpay === 'undefined') {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.onload = resolve;
        script.onerror = () => reject(new Error("Failed to load Razorpay SDK"));
        document.body.appendChild(script);
      });
    }

    // Try reading registration inputs from DOM if present
    const regNameInput = $('#regNameInput') || $('#royalRegName');
    const regPhoneInput = $('#regPhoneInput') || $('#royalRegPhone');
    const regBizInput = $('#regBusinessInput') || $('#royalRegShop');
    const regAddrInput = $('#regAddressInput') || $('#royalRegAddress');

    if (regNameInput && regNameInput.value.trim()) {
      localStorage.setItem('vfs_customer_name', regNameInput.value.trim());
    }
    if (regPhoneInput && regPhoneInput.value.trim()) {
      const cleanInputP = regPhoneInput.value.trim().replace(/\D/g, '').slice(-10);
      if (cleanInputP.length === 10) localStorage.setItem('vfs_customer_phone', cleanInputP);
    }
    if (regBizInput && regBizInput.value.trim()) {
      localStorage.setItem('vfs_business_name', regBizInput.value.trim());
    }
    if (regAddrInput && regAddrInput.value.trim()) {
      localStorage.setItem('vfs_customer_address', regAddrInput.value.trim());
    }

    let savedPhone = (localStorage.getItem('vfs_customer_phone') || localStorage.getItem('vfs_phone') || '').replace(/\D/g, '').slice(-10);
    let savedName = localStorage.getItem('vfs_customer_name') || '';
    let savedBiz = localStorage.getItem('vfs_business_name') || '';
    let savedAddr = localStorage.getItem('vfs_customer_address') || '';
    let savedEmail = localStorage.getItem('vfs_customer_email') || 'customer@vfsjewels.store';

    // Prompt for missing Phone or Name before launching Razorpay
    if (!savedPhone || savedPhone.length !== 10) {
      const pInput = prompt("Please enter your 10-digit WhatsApp mobile number to register your membership:", "");
      if (!pInput) return;
      savedPhone = pInput.replace(/\D/g, '').slice(-10);
      if (savedPhone.length !== 10) {
        alert("Invalid mobile number. Please enter a valid 10-digit number.");
        return;
      }
      localStorage.setItem('vfs_customer_phone', savedPhone);
    }

    if (!savedName || savedName === 'Reseller Customer') {
      const nInput = prompt("Please enter your full name for Customer Database:", "Wholesale Member");
      savedName = (nInput && nInput.trim()) ? nInput.trim() : "Wholesale Member";
      localStorage.setItem('vfs_customer_name', savedName);
    }

    const amountInPaise = Math.round(numAmt * 100);

    const createRes = await fetch('/api/create-razorpay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: numAmt, currency: 'INR', receipt: 'adv_' + Date.now() })
    });
    const createData = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !createData.id || !createData.keyId) {
      alert(createData.error || 'Online payments are currently unavailable. Please try again later.');
      return;
    }

    const options = {
      key: createData.keyId,
      amount: createData.amount || amountInPaise,
      currency: "INR",
      name: "VFS JEWELS",
      description: `Wholesale Portal Access ₹${numAmt.toLocaleString('en-IN')} Advance`,
      image: "https://res.cloudinary.com/cwx4zame/image/upload/v1783183760/ze9xek1cled8puy6vfex.png",
      order_id: createData.id,
      handler: async function (response) {
        let pPhone = (localStorage.getItem('vfs_customer_phone') || localStorage.getItem('vfs_phone') || savedPhone || '').replace(/\D/g, '').slice(-10);
        let pName = localStorage.getItem('vfs_customer_name') || savedName || 'Wholesale Member';
        let pBiz = localStorage.getItem('vfs_business_name') || savedBiz || 'Reseller Business';
        let pAddr = localStorage.getItem('vfs_customer_address') || savedAddr || 'India';
        let pEmail = localStorage.getItem('vfs_customer_email') || savedEmail || '';
        if (!pPhone || pPhone.length !== 10) pPhone = savedPhone;

        const verifyRes = await fetch('/api/verify-razorpay-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
            purpose: 'wholesale_unlock',
            phone: pPhone
          })
        });
        const verifyData = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok || !verifyData.verified) {
          alert('Payment verification failed: ' + (verifyData.error || 'Please contact support with your payment ID.'));
          return;
        }

        const paidUnlockFee = Number(verifyData.amount) || numAmt || 1000;
        const newBal = verifyData.walletBalance !== null && verifyData.walletBalance !== undefined
          ? Number(verifyData.walletBalance)
          : (parseFloat(localStorage.getItem('vfs_wallet_balance') || '0') + paidUnlockFee);

        const docPayload = {
          name: pName,
          businessName: pBiz,
          shopName: pBiz,
          phone: pPhone,
          email: pEmail,
          address: pAddr,
          unlocked: true,
          paymentStatus: 'paid',
          advancePaid: paidUnlockFee,
          walletBalance: newBal,
          razorpayPaymentId: response.razorpay_payment_id || '',
          razorpayOrderId: response.razorpay_order_id || '',
          registeredAt: Date.now(),
          updatedAt: Date.now()
        };

        localStorage.setItem('vfs_wholesale_unlocked', 'true');
        localStorage.setItem('vfs_wholesale_paid', 'true');
        localStorage.setItem('vfs_wholesale_unlocked_date', new Date().toISOString());
        localStorage.setItem('vfs_user_mode', 'wholesale');
        localStorage.setItem('vfs_shopping_mode', 'wholesale');
        localStorage.setItem('vfs_customer_phone', pPhone);
        localStorage.setItem('vfs_customer_name', pName);
        localStorage.setItem('vfs_wallet_balance', newBal.toString());
        document.documentElement.setAttribute('data-shopping-mode', 'wholesale');
        if (typeof wholesaleUnlocked !== 'undefined') wholesaleUnlocked = true;

        try {
          const mockUsers = JSON.parse(localStorage.getItem('vfs_wholesale_users') || '{}');
          mockUsers[pPhone] = docPayload;
          localStorage.setItem('vfs_wholesale_users', JSON.stringify(mockUsers));
        } catch(lsErr) {}

        try {
          fetch('/api/send-wholesale-welcome', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: pName,
              businessName: pBiz,
              phone: pPhone,
              address: pAddr,
              email: pEmail,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature
            })
          }).catch(() => {});
        } catch(waErr) {}

        window.completeWholesaleUnlock();
        alert(`🎉 Payment verified! Your Wholesale Portal is unlocked and ₹${paidUnlockFee.toLocaleString('en-IN')} has been credited to your wallet (+91 ${pPhone})!`);
      },
      prefill: {
        name: savedName,
        email: savedEmail,
        contact: savedPhone
      },
      theme: {
        color: "#D4AF37"
      },
      modal: {
        ondismiss: function() {
          console.log("Razorpay modal dismissed by user.");
        }
      }
    };

    const rzp = new window.Razorpay(options);
    rzp.open();
  } catch(err) {
    console.error("Razorpay Trigger Error:", err);
    alert("Razorpay payment error: " + err.message);
  }
};

// 8. Master Event Listener Initializer
function initAllMasterModalListeners() {
  // A. INSTANT POPUP ON SITE OPEN
  const unlocked = localStorage.getItem('vfs_wholesale_unlocked') === 'true';
  if (!unlocked) {
    setTimeout(() => {
      window.openWelcomeModeModal();
    }, 150);
  }

  // A2. Wire the OLD modeSelectorModal wholesale/retail cards (backup modal)
  const selectWholesaleCard = document.getElementById('selectWholesaleCard');
  const selectRetailCard = document.getElementById('selectRetailCard');
  if (selectWholesaleCard) {
    selectWholesaleCard.onclick = function(e) {
      e.preventDefault();
      const oldModal = document.getElementById('modeSelectorModal');
      if (oldModal) oldModal.classList.remove('active');
      openWholesaleFunnel();
    };
  }
  if (selectRetailCard) {
    selectRetailCard.onclick = function(e) {
      e.preventDefault();
      const oldModal = document.getElementById('modeSelectorModal');
      if (oldModal) oldModal.classList.remove('active');
      if (typeof switchModeSeamlessly === 'function') switchModeSeamlessly('retail');
    };
  }

  // A3. Wire Wholesale Terms Modal checkbox + Accept button
  const agreeTermsCb = document.getElementById('agreeWholesaleTerms');
  const btnAcceptTerms = document.getElementById('btnAcceptTerms');
  const btnCancelTerms = document.getElementById('btnCancelTerms');
  if (agreeTermsCb && btnAcceptTerms) {
    agreeTermsCb.addEventListener('change', function() {
      if (this.checked) {
        btnAcceptTerms.removeAttribute('disabled');
        btnAcceptTerms.style.opacity = '1';
        btnAcceptTerms.style.cursor = 'pointer';
      } else {
        btnAcceptTerms.setAttribute('disabled', 'true');
        btnAcceptTerms.style.opacity = '0.6';
        btnAcceptTerms.style.cursor = 'not-allowed';
      }
    });
    btnAcceptTerms.onclick = function(e) {
      e.preventDefault();
      const termsModal = document.getElementById('wholesaleTermsModal');
      if (termsModal) termsModal.classList.remove('active');
      // Skip Google login — go straight to phone entry + payment
      window._showWholesalePhoneEntry();
    };
  }
  if (btnCancelTerms) {
    btnCancelTerms.onclick = function(e) {
      e.preventDefault();
      const termsModal = document.getElementById('wholesaleTermsModal');
      if (termsModal) termsModal.classList.remove('active');
      window.openWelcomeModeModal();
    };
  }

  // B. Theme Toggle Buttons
  const themeBtns = document.querySelectorAll('#themeToggleBtn, #themeToggle, .theme-toggle-btn, [aria-label="Toggle Theme"]');
  themeBtns.forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      window.toggleTheme();
    };
  });

  // C. Wallet Buttons & Modal Listeners
  const walletBtns = document.querySelectorAll('#openWalletModal, #walletBtn, #headerWalletBtn, .wallet-btn');
  walletBtns.forEach(btn => {
    btn.onclick = (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      window.openWalletModalFunc();
    };
  });

  const closeWalletBtn = document.getElementById('closeWalletModal');
  if (closeWalletBtn) {
    closeWalletBtn.onclick = (e) => {
      e.preventDefault();
      window.closeWalletModalFunc();
    };
  }

  const walletModal = document.getElementById('walletModal');
  if (walletModal) {
    walletModal.onclick = function(e) {
      if (e.target === walletModal) window.closeWalletModalFunc();
    };
  }

  const walletSwitchBtn = document.getElementById('walletSwitchUserBtn');
  if (walletSwitchBtn) {
    walletSwitchBtn.onclick = function(e) {
      e.preventDefault();
      localStorage.removeItem('vfs_customer_phone');
      const loggedOutView = document.getElementById('walletViewLoggedOut');
      const loggedInView = document.getElementById('walletViewLoggedIn');
      if (loggedOutView) loggedOutView.style.display = 'block';
      if (loggedInView) loggedInView.style.display = 'none';
    };
  }

  const walletForm = document.getElementById('walletLoginForm');
  if (walletForm) {
    walletForm.onsubmit = async function(e) {
      e.preventDefault();
      const phoneInput = document.getElementById('walletLoginPhone');
      const phone = phoneInput ? phoneInput.value.trim().replace(/\D/g, '') : '';
      if (phone && phone.length === 10) {
        localStorage.setItem('vfs_customer_phone', phone);
        await window.openWalletModalFunc();
        if (typeof toast === 'function') toast("Wallet balance updated!");
      } else {
        alert("Please enter a valid 10-digit mobile number.");
      }
    };
  }

  // D. Shopping Mode Toggle Buttons
  const modeBtns = document.querySelectorAll('#openModeModal, #modeToggleBtn, #modeToggle, [data-action="toggle-mode"], .mode-toggle-btn, .shopping-mode-btn');
  modeBtns.forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      window.openWelcomeModeModal();
    };
  });

  // E. Welcome Modal Preference Choice Buttons
  const wholesaleChoiceBtn = document.getElementById('chooseWholesaleBtn');
  const retailChoiceBtn = document.getElementById('chooseRetailBtn');
  
  if (wholesaleChoiceBtn) {
    wholesaleChoiceBtn.onclick = (e) => {
      e.preventDefault();
      window.closeWelcomeModeModal();
      openWholesaleFunnel();
    };
  }

  if (retailChoiceBtn) {
    retailChoiceBtn.onclick = (e) => {
      e.preventDefault();
      window.closeWelcomeModeModal();
      if (typeof switchModeSeamlessly === 'function') {
        switchModeSeamlessly('retail');
      }
    };
  }

  const welcomeModeModalEl = document.getElementById('welcomeModeModal');
  if (welcomeModeModalEl) {
    welcomeModeModalEl.onclick = function(e) {
      if (e.target === welcomeModeModalEl) window.closeWelcomeModeModal();
    };
  }

  // F. Sign-In Buttons — wire to Google sign-in handler
  const gBtns = [
    document.getElementById('btnGoogleSignIn'),
    document.getElementById('royalBtnGoogleSignIn'),
    document.getElementById('googleSignInBtn')
  ];
  gBtns.forEach(btn => {
    if (btn) btn.onclick = window.handleUniversalGoogleSignIn;
  });

  // G. Cancel Buttons
  const cancelBtns = [
    document.getElementById('btnCancelLogin'),
    document.getElementById('royalBtnCancelAuth'),
    document.getElementById('royalBtnCancelTerms'),
    document.getElementById('royalBtnCancelRegister'),
    document.getElementById('btnCancelUnlock')
  ];
  cancelBtns.forEach(btn => {
    if (btn) btn.onclick = function(e) {
      if (e) e.preventDefault();
      window.closeWholesaleLoginModal();
      const unlockModal = document.getElementById('wholesaleUnlockModal');
      if (unlockModal) {
        unlockModal.style.display = 'none';
        unlockModal.classList.remove('active');
      }
      document.body.style.overflow = '';
    };
  });

  // H. Register Form Submit — save details + send WhatsApp welcome + go to payment
  const regBtn = document.getElementById('btnRegisterUser');
  if (regBtn) {
    regBtn.onclick = async function(e) {
      if (e) e.preventDefault();
      const nameInp = document.getElementById('regNameInput');
      const bizInp = document.getElementById('regBusinessInput');
      const phoneInp = document.getElementById('regPhoneInput');
      const addrInp = document.getElementById('regAddressInput');
      const phone = phoneInp ? phoneInp.value.trim().replace(/\D/g, '') : '';
      if (!phone || phone.length !== 10) {
        alert('Please enter a valid 10-digit WhatsApp number.');
        return;
      }
      const name = nameInp ? nameInp.value.trim() : '';
      const biz = bizInp ? bizInp.value.trim() : '';
      const addr = addrInp ? addrInp.value.trim() : '';
      const email = localStorage.getItem('vfs_customer_email') || '';

      // Save to localStorage
      localStorage.setItem('vfs_customer_phone', phone);
      localStorage.setItem('vfs_customer_name', name);
      localStorage.setItem('vfs_business_name', biz);
      localStorage.setItem('vfs_customer_address', addr);

      // Send WhatsApp welcome immediately on registration
      try {
        fetch('/api/send-wholesale-welcome', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, businessName: biz, phone, address: addr, email })
        });
      } catch(err) {
        console.warn('WhatsApp welcome send note:', err);
      }

      window.openWholesaleUnlockModal();
      const fee = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
      if (typeof toast === 'function') toast(`Registration saved! Proceeding to ₹${fee.toLocaleString('en-IN')} Advance Payment 💳`);
    };
  }

  // I. Razorpay Pay Button in Unlock Modal
  const razorpayUnlockBtn = document.getElementById('btnUnlockRazorpayPay');
  if (razorpayUnlockBtn) {
    razorpayUnlockBtn.onclick = function(e) {
      if (e) e.preventDefault();
      const fee = typeof getWholesalePortalFee === 'function' ? getWholesalePortalFee() : 1000;
      window.triggerRazorpayUnlock(fee);
    };
  }

  // J. Modal Backdrop Click Close
  const welcomeModal = document.getElementById('welcomeModeModal');
  if (welcomeModal) {
    welcomeModal.onclick = function(e) {
      if (e.target === welcomeModal) window.closeWelcomeModeModal();
    };
  }

  // K. Live Slot Booking Initialization
  initLiveSlotBooking();
}

// 7B. Razorpay ₹500 Slot Booking SDK Trigger
window.triggerRazorpaySlotBooking = async function(slotData = {}) {
  try {
    if (typeof toast === 'function') toast("Opening Razorpay for 8:30 PM Slot... 💳");

    if (typeof window.Razorpay === 'undefined') {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.onload = resolve;
        script.onerror = () => reject(new Error("Failed to load Razorpay SDK"));
        document.body.appendChild(script);
      });
    }

    const savedPhone = slotData.phone || localStorage.getItem('vfs_customer_phone') || '';
    const savedName = slotData.name || localStorage.getItem('vfs_customer_name') || 'Customer';

    const createRes = await fetch('/api/create-razorpay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 500, currency: 'INR', receipt: 'slot_' + Date.now() })
    });
    const createData = await createRes.json().catch(() => ({}));
    if (!createRes.ok || !createData.id || !createData.keyId) {
      alert(createData.error || 'Slot booking payments are temporarily unavailable.');
      return;
    }

    const options = {
      key: createData.keyId,
      amount: createData.amount || 50000,
      currency: "INR",
      name: "VFS JEWELS",
      description: "Live 8:30 PM Video Session Slot Booking (₹500)",
      image: "https://res.cloudinary.com/cwx4zame/image/upload/v1783183760/ze9xek1cled8puy6vfex.png",
      order_id: createData.id,
      handler: async function (response) {
        const todayStr = new Date().toISOString().split('T')[0];
        const cleanPhone = String(savedPhone || '').replace(/\D/g, '').slice(-10);

        const apiRes = await fetch('/api/save-slot-booking', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: savedName,
            phone: cleanPhone,
            city: slotData.city || '',
            date: todayStr,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature
          })
        });
        const apiData = await apiRes.json().catch(() => ({}));
        if (!apiRes.ok) {
          alert('Slot booking verification failed: ' + (apiData.error || 'Please contact support.'));
          return;
        }

        // 3. Show Toast Confirmation
        if (typeof toast === 'function') toast('🎉 8:30 PM Live Session Booked! Payment Confirmed.');
      },
      prefill: {
        name: savedName,
        contact: savedPhone
      },
      theme: {
        color: "#D4AF37"
      }
    };

    const rzp = new window.Razorpay(options);
    rzp.open();
  } catch(err) {
    console.error("Razorpay Slot Trigger Error:", err);
    alert("Razorpay payment error: " + err.message);
  }
};

function initLiveSlotBooking() {
  const containers = document.querySelectorAll('#slotStatusContainer, #slotStatusContainerVc, .slot-status-container');
  if (!containers || containers.length === 0) return;

  const todayStr = new Date().toISOString().split('T')[0];
  let isSlotEnabledToday = false;
  let currentBookedCount = 0;

  const renderSlotUI = () => {
    containers.forEach(c => {
      if (!isSlotEnabledToday) {
        c.innerHTML = `
          <div style="text-align:center; padding:24px 16px; background:rgba(231, 76, 60, 0.08); border-radius:12px; border:1px solid rgba(231, 76, 60, 0.4); margin-bottom:16px;">
            <span style="background:#e74c3c; color:#fff; font-size:0.9rem; font-weight:800; padding:6px 14px; border-radius:4px; text-transform:uppercase; letter-spacing:0.5px; display:inline-block; margin-bottom:12px;">🔒 BOOKING CURRENTLY CLOSED</span>
            <h3 style="font-size:1.4rem; color:var(--text-primary); margin-bottom:8px; font-weight:800; font-family:var(--font-heading);">Today's 8:30 PM Session Is Closed</h3>
            <p style="font-size:1.1rem; color:var(--text-muted); line-height:1.5; margin:0;">
              Live Video Preview slots reset automatically at 12:00 AM midnight every day. Booking opens once enabled by our host for today's 8:30 PM session. Please check back later!
            </p>
          </div>`;
        return;
      }

      const totalSlots = 24;
      const availableSlots = Math.max(0, totalSlots - currentBookedCount);

      const activeFormHtml = `
        <div style="text-align:center; margin-bottom:16px; padding:12px; background:rgba(212, 175, 55, 0.1); border-radius:8px; border:1px solid #D4AF37;">
          <strong style="font-size:1.2rem; color:#D4AF37; display:block; text-transform:uppercase; letter-spacing:0.5px;">⚡ ${availableSlots} OF ${totalSlots} SLOTS AVAILABLE FOR TODAY'S 8:30 PM SESSION</strong>
          <div style="font-size:1.15rem; color:var(--text-primary); font-weight:700; margin-top:6px;">💳 Slot Booking Fee: <span style="color:#D4AF37; font-size:1.3rem; font-weight:900;">₹500</span></div>
        </div>
        <form class="slot-booking-form-class" style="display:flex; flex-direction:column; gap:12px; text-align:left;">
          <div>
            <label style="display:block; font-size:1.1rem; font-weight:700; margin-bottom:4px; color:var(--text-primary);">Your Full Name</label>
            <input type="text" class="slot-name-class" placeholder="Enter your full name" required style="width:100%; padding:10px 12px; border-radius:6px; border:1px solid var(--border-color); background:var(--bg-secondary); color:var(--text-primary); font-size:1.2rem; outline:none;">
          </div>
          <div>
            <label style="display:block; font-size:1.1rem; font-weight:700; margin-bottom:4px; color:var(--text-primary);">WhatsApp Phone Number</label>
            <input type="tel" class="slot-phone-class" placeholder="10-digit mobile number" maxlength="10" required style="width:100%; padding:10px 12px; border-radius:6px; border:1px solid var(--border-color); background:var(--bg-secondary); color:var(--text-primary); font-size:1.2rem; outline:none;">
          </div>
          <div>
            <label style="display:block; font-size:1.1rem; font-weight:700; margin-bottom:4px; color:var(--text-primary);">City</label>
            <input type="text" class="slot-city-class" placeholder="Enter your city" required style="width:100%; padding:10px 12px; border-radius:6px; border:1px solid var(--border-color); background:var(--bg-secondary); color:var(--text-primary); font-size:1.2rem; outline:none;">
          </div>
          <button type="submit" class="btn-primary" style="padding:14px; font-weight:900; text-transform:uppercase; margin-top:8px; font-size:1.3rem; border:none; cursor:pointer; background:#D4AF37; color:#121212; border-radius:8px; letter-spacing:0.5px; box-shadow:0 4px 15px rgba(212,175,55,0.35);">💳 Pay ₹500 &amp; Confirm 8:30 PM Booking →</button>
        </form>`;

      c.innerHTML = activeFormHtml;
      const form = c.querySelector('.slot-booking-form-class');
      if (form) {
        const savedName = localStorage.getItem('vfs_customer_name') || '';
        const savedPhone = localStorage.getItem('vfs_customer_phone') || '';
        const nameInp = form.querySelector('.slot-name-class');
        const phoneInp = form.querySelector('.slot-phone-class');
        if (nameInp && savedName) nameInp.value = savedName;
        if (phoneInp && savedPhone) phoneInp.value = savedPhone;

        form.onsubmit = async function(e) {
          e.preventDefault();
          const name = nameInp ? nameInp.value.trim() : '';
          const phone = phoneInp ? phoneInp.value.trim().replace(/\D/g, '') : '';
          const city = form.querySelector('.slot-city-class')?.value.trim() || '';

          if (!phone || phone.length !== 10) {
            alert("Please enter a valid 10-digit WhatsApp phone number.");
            return;
          }

          localStorage.setItem('vfs_customer_phone', phone);
          if (name) localStorage.setItem('vfs_customer_name', name);

          // Close modal
          const vcModalEl = document.getElementById('vcModal');
          const slotModalEl = document.getElementById('slotBookingModal');
          if (vcModalEl) vcModalEl.classList.remove('active');
          if (slotModalEl) { slotModalEl.style.display = 'none'; slotModalEl.classList.remove('active'); }
          document.body.style.overflow = '';

          // Open Razorpay Slot Booking Payment
          if (typeof window.triggerRazorpaySlotBooking === 'function') {
            window.triggerRazorpaySlotBooking({ name, phone, city });
          } else {
            if (typeof toast === 'function') toast('🎉 8:30 PM Live Session Booked!');
          }
        };
      }
    });
  };

  // 1. Initial REST API Fetch for Slot Settings & Bookings Count
  (async () => {
    try {
      // Fetch slot settings
      const settingsRes = await fetch('https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/settings/live_slot_settings');
      if (settingsRes.ok) {
        const sData = await settingsRes.json();
        const fields = sData.fields || {};
        const settingDate = fields.date ? fields.date.stringValue : '';
        const enabled = fields.enabled ? fields.enabled.booleanValue : false;
        // Enabled ONLY if stored date is today AND enabled is true
        isSlotEnabledToday = (settingDate === todayStr) && enabled;
      }

      // Fetch bookings count
      const res = await fetch('https://firestore.googleapis.com/v1/projects/vfs-jewellery/databases/(default)/documents/live_slot_bookings');
      if (res.ok) {
        const data = await res.json();
        const docs = data.documents || [];
        const todayDocs = docs.filter(d => d.fields && d.fields.date && d.fields.date.stringValue === todayStr);
        const uniquePhones = new Set();
        todayDocs.forEach(d => {
          const p = (d.fields && d.fields.phone && d.fields.phone.stringValue) ? d.fields.phone.stringValue.replace(/\D/g, '').slice(-10) : (d.name || Math.random());
          uniquePhones.add(p);
        });
        currentBookedCount = uniquePhones.size;
      }
      renderSlotUI();
    } catch (e) {
      console.warn('Initial REST slot fetch note:', e);
      renderSlotUI();
    }
  })();

  // 2. Real-time Firestore SDK Listeners
  const setupRealtimeWebListener = () => {
    if (window.db) {
      try {
        // Real-time listener for Settings
        if (window.webSlotSettingsUnsub) window.webSlotSettingsUnsub();
        window.webSlotSettingsUnsub = window.db.collection('settings').doc('live_slot_settings')
          .onSnapshot(doc => {
            if (doc.exists) {
              const data = doc.data();
              isSlotEnabledToday = (data.date === todayStr) && !!data.enabled;
              renderSlotUI();
            }
          });

        // Real-time listener for Bookings (deduplicated by phone so 1 customer takes 1 slot)
        if (window.webSlotUnsub) window.webSlotUnsub();
        window.webSlotUnsub = window.db.collection('live_slot_bookings')
          .where('date', '==', todayStr)
          .onSnapshot(snap => {
            const uniquePhones = new Set();
            if (snap && snap.docs) {
              snap.docs.forEach(d => {
                const b = d.data();
                const p = (b.phone || '').replace(/\D/g, '').slice(-10) || d.id;
                uniquePhones.add(p);
              });
            }
            currentBookedCount = uniquePhones.size;
            renderSlotUI();
          });
      } catch (e) {
        console.warn('Web real-time slot setup note:', e);
      }
    }
  };

  setupRealtimeWebListener();
  if (!window.db) {
    const interval = setInterval(() => {
      if (window.db) {
        setupRealtimeWebListener();
        clearInterval(interval);
      }
    }, 1000);
    setTimeout(() => clearInterval(interval), 10000);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAllMasterModalListeners);
} else {
  initAllMasterModalListeners();
}

// ── Universal Keyboard Navigation (PDP & Tinder Swiper) ──
document.addEventListener('keydown', (e) => {
  const activeEl = document.activeElement;
  if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) {
    return;
  }

  const pdpOverlay = document.querySelector('#pdpOverlay');
  const isPdpOpen = pdpOverlay && (pdpOverlay.classList.contains('active') || pdpOverlay.style.display === 'flex' || pdpOverlay.style.display === 'block');

  if (isPdpOpen) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const addBtn = document.querySelector('#pdpBtnAdd');
      if (addBtn) addBtn.click();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      // Left Arrow -> Next Product
      if (typeof window.currentPdpProductId !== 'undefined' && typeof getFullCatalog === 'function') {
        const catalog = getFullCatalog();
        const currentIdx = catalog.findIndex(x => x.id === window.currentPdpProductId);
        if (currentIdx !== -1 && catalog.length > 0) {
          const nextIdx = (currentIdx + 1) % catalog.length;
          openPDP(catalog[nextIdx].id);
        }
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      // Right Arrow -> Previous Product
      if (typeof window.currentPdpProductId !== 'undefined' && typeof getFullCatalog === 'function') {
        const catalog = getFullCatalog();
        const currentIdx = catalog.findIndex(x => x.id === window.currentPdpProductId);
        if (currentIdx !== -1 && catalog.length > 0) {
          const prevIdx = (currentIdx - 1 + catalog.length) % catalog.length;
          openPDP(catalog[prevIdx].id);
        }
      }
    }
    return;
  }

  // Tinder Swiper Card Keyboard Navigation (when PDP is not open)
  const tinderStack = document.querySelector('#tinderCardStack');
  if (tinderStack) {
    const cards = tinderStack.querySelectorAll('.tinder-card');
    if (cards && cards.length > 0 && typeof window.executeSwipe === 'function') {
      if (e.key === 'Enter' || e.key === 'ArrowRight') {
        e.preventDefault();
        window.executeSwipe(true); // Like / Add to Cart
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        window.executeSwipe(false); // Dislike / Skip
      }
    }
  }
});

// ── Customer Care & Support Modal Controller ──
window.openCustomerCareModal = function() {
  const modal = document.getElementById('customerCareModal');
  if (modal) {
    modal.classList.add('active');
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
  }
};

window.closeCustomerCareModal = function() {
  const modal = document.getElementById('customerCareModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
    document.body.style.overflow = '';
  }
};

// Render dynamic header categories immediately on startup
if (typeof window.renderDynamicHeaderCategories === 'function') {
  window.renderDynamicHeaderCategories();
}
document.addEventListener('DOMContentLoaded', () => {
  if (typeof window.renderDynamicHeaderCategories === 'function') {
    window.renderDynamicHeaderCategories();
  }
});

