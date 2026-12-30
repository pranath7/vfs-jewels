/* ============================================================
   VFS Jewels — Global Real-Time Error Monitor & Reporter
   Captures JS errors, promise rejections, broken critical assets,
   and /api/* 5xx failures and reports them to /api/monitor.
   ============================================================ */
(function () {
  if (window.__VFS_MONITOR_INIT__) return;
  window.__VFS_MONITOR_INIT__ = true;

  var ENDPOINT = '/api/monitor';
  var seen = {};
  var count = 0;
  var windowStart = Date.now();

  function canSend(fp) {
    var now = Date.now();
    if (now - windowStart > 60000) {
      windowStart = now;
      count = 0;
      seen = {};
    }
    if (count >= 5 || seen[fp]) return false;
    seen[fp] = true;
    count++;
    return true;
  }

  function sendReport(payload) {
    try {
      var host = String(window.location.hostname || '');
      if (/^vfs-jewels-[a-z0-9]+-/i.test(host) && /\.vercel\.app$/i.test(host)) return;
      var msg = String(payload.message || '').trim();
      if (!msg || /^Script error\.?$/i.test(msg)) return;
      var src = String(payload.source || '');
      if (/extension:\/\//i.test(src)) return;
      if (/\/_vercel\/(insights|speed-insights)\//i.test(src) || /\/_vercel\/(insights|speed-insights)\//i.test(msg)) return;
      if (msg === 'Unknown JS error' && !src && !payload.lineno) return;

      var fp = (payload.type || 'err') + '|' + msg.slice(0, 100) + '|' + src + '|' + (payload.lineno || 0);
      if (!canSend(fp)) return;

      var body = JSON.stringify({
        type: payload.type || 'js_error',
        message: msg.slice(0, 500),
        source: src.slice(0, 300),
        lineno: payload.lineno || 0,
        colno: payload.colno || 0,
        stack: String(payload.stack || '').slice(0, 1000),
        page: window.location.href.slice(0, 300),
        userAgent: (navigator.userAgent || '').slice(0, 200)
      });

      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(ENDPOINT, blob)) return;
      }
      if (typeof _origFetch === 'function') {
        _origFetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          keepalive: true
        }).catch(function () {});
      }
    } catch (e) {}
  }

  var _origFetch = window.fetch ? window.fetch.bind(window) : null;

  // 1. Runtime JS errors & broken critical script/image loads
  window.addEventListener('error', function (event) {
    if (!event) return;
    if (event.target && event.target !== window && (event.target.tagName === 'SCRIPT' || event.target.tagName === 'IMG')) {
      var assetUrl = event.target.src || '';
      if (assetUrl && !/\/_vercel\/(insights|speed-insights)\//i.test(assetUrl) && (assetUrl.indexOf(window.location.origin) === 0 || assetUrl.indexOf('res.cloudinary.com') !== -1)) {
        sendReport({
          type: 'asset_' + event.target.tagName.toLowerCase(),
          message: 'Failed to load ' + event.target.tagName.toLowerCase() + ': ' + assetUrl,
          source: assetUrl
        });
      }
      return;
    }
    sendReport({
      type: 'js_error',
      message: event.message || (event.error && event.error.message) || 'Unknown JS error',
      source: event.filename || '',
      lineno: event.lineno || 0,
      colno: event.colno || 0,
      stack: (event.error && event.error.stack) || ''
    });
  }, true);

  // 2. Unhandled Promise rejections
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    var msg = reason ? (reason.message || String(reason)) : 'Unhandled promise rejection';
    if (/AbortError/i.test(msg)) return;
    sendReport({
      type: 'promise_rejection',
      message: msg,
      source: 'unhandledrejection',
      stack: (reason && reason.stack) || ''
    });
  });

  // 3. Passive monitor for /api/* 5xx responses (never modifies response or throws)
  if (_origFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var isOwnApi = (url.indexOf('/api/') === 0 || url.indexOf(window.location.origin + '/api/') === 0) && url.indexOf('/api/monitor') === -1;
      return _origFetch(input, init).then(function (res) {
        if (isOwnApi && res && res.status >= 500) {
          sendReport({
            type: 'api_5xx',
            message: 'API returned HTTP ' + res.status + ' for ' + url.split('?')[0],
            source: url.split('?')[0]
          });
        }
        return res;
      }, function (err) {
        if (isOwnApi) {
          sendReport({
            type: 'api_network',
            message: 'Network failure calling ' + url.split('?')[0] + ': ' + (err && err.message || err),
            source: url.split('?')[0]
          });
        }
        throw err;
      });
    };
  }

  window.vfsReportError = function (err, context) {
    sendReport({
      type: 'manual_error',
      message: (err && err.message) ? err.message : String(err),
      source: context || 'manual',
      stack: (err && err.stack) || ''
    });
  };
})();
