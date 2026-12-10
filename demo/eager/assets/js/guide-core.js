/* Shared page behaviour: the detail viewer and the lazy star index.
   Loaded by both entries (defer). Entry-specific strategy lives in
   assets/js/entry.js.

   The detail plate is NOT referenced by any markup until the reader opens the
   viewer. The viewer assigns data-hires to the <img> inside the click handler,
   so the network request for the high-resolution plate is attributed to the
   interaction, and browsers that measure resource priority see it start at
   click time rather than during page load. */

(function () {
  'use strict';

  var CORE_VERSION = 'core-2026.12';

  // ---- detail viewer -----------------------------------------------------

  var layer = document.getElementById('detail-layer');
  var openBtn = document.getElementById('open-detail');
  var closeBtn = document.getElementById('close-detail');
  var stage = document.getElementById('detail-stage');
  var canvas = document.getElementById('detail-canvas');
  var image = document.getElementById('detail-image');
  var loading = document.getElementById('detail-loading');
  var notes = document.getElementById('detail-notes');

  if (layer && openBtn && image) {
    var imageRequested = false;
    var lastFocus = null;
    var zoom = 'fit';

    var NOTE_ITEMS = [
      '主观测台 · 口径 600 mm',
      '备用观测点 · 东侧 300 m',
      '河谷步道 · 橙色路线',
      '光害缓冲区 · 3 km'
    ];

    NOTE_ITEMS.forEach(function (text) {
      var li = document.createElement('li');
      li.textContent = text;
      notes.appendChild(li);
    });

    function setVisible(visible) {
      if (visible) {
        layer.hidden = false;
        void layer.offsetWidth; // let the opacity transition run
        layer.classList.add('is-open');
        document.body.style.overflow = 'hidden';
        openBtn.setAttribute('aria-expanded', 'true');
        closeBtn.focus();
      } else {
        layer.classList.remove('is-open');
        document.body.style.overflow = '';
        openBtn.setAttribute('aria-expanded', 'false');
        window.setTimeout(function () {
          layer.hidden = true;
        }, 180);
        if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
      }
    }

    function settleReady() {
      loading.hidden = true;
      canvas.classList.add('is-ready');
      stage.dataset.state = 'ready';
      applyZoom(zoom);
    }

    function showError(message) {
      loading.hidden = false;
      loading.innerHTML = '';
      var p = document.createElement('p');
      p.className = 'detail-error';
      p.textContent = message;
      loading.appendChild(p);
      stage.dataset.state = 'error';
    }

    function loadHires() {
      if (imageRequested) return;
      imageRequested = true;
      loading.hidden = false;
      stage.dataset.state = 'loading';

      if (image.getAttribute('data-preloaded') === 'yes') {
        // Entry A already started it before the click; just wait for it.
        if (image.complete && image.naturalWidth > 0) {
          settleReady();
          return;
        }
        image.addEventListener('load', settleReady, { once: true });
        image.addEventListener('error', function () {
          showError('高清细节暂时取不回来，请关闭后重试。');
        }, { once: true });
        return;
      }

      // Entry B path: this assignment is the first reference to the hires URL.
      image.src = image.getAttribute('data-hires');
      image.addEventListener('load', settleReady, { once: true });
      image.addEventListener('error', function () {
        showError('高清细节暂时取不回来，请关闭后重试。');
      }, { once: true });
    }

    function applyZoom(mode) {
      zoom = mode;
      if (mode === 'fit') {
        canvas.style.width = '';
      } else {
        var factor = Number(mode) || 1;
        canvas.style.width = Math.round(canvas.clientWidth * factor) + 'px';
      }
      stage.style.overflow = 'auto';
      var buttons = layer.querySelectorAll('.zoom-btn');
      Array.prototype.forEach.call(buttons, function (btn) {
        btn.classList.toggle('is-active', btn.getAttribute('data-zoom') === String(mode));
      });
    }

    openBtn.addEventListener('click', function () {
      lastFocus = document.activeElement;
      setVisible(true);
      loadHires();
      window.__guide = window.__guide || {};
      window.__guide.detailOpenedAt = performance.now();
    });

    closeBtn.addEventListener('click', function () {
      setVisible(false);
    });

    layer.addEventListener('click', function (event) {
      if (event.target === layer) setVisible(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !layer.hidden) setVisible(false);
    });

    Array.prototype.forEach.call(layer.querySelectorAll('.zoom-btn'), function (btn) {
      btn.addEventListener('click', function () {
        applyZoom(btn.getAttribute('data-zoom'));
      });
    });

    // Drag-to-pan on the zoomed plate.
    var dragging = false;
    var startX = 0;
    var startY = 0;
    var startLeft = 0;
    var startTop = 0;
    stage.addEventListener('pointerdown', function (event) {
      if (zoom === 'fit') return;
      dragging = true;
      stage.classList.add('is-dragging');
      startX = event.clientX;
      startY = event.clientY;
      startLeft = stage.scrollLeft;
      startTop = stage.scrollTop;
      stage.setPointerCapture(event.pointerId);
    });
    stage.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      stage.scrollLeft = startLeft - (event.clientX - startX);
      stage.scrollTop = startTop - (event.clientY - startY);
    });
    stage.addEventListener('pointerup', function (event) {
      dragging = false;
      stage.classList.remove('is-dragging');
      stage.releasePointerCapture(event.pointerId);
    });
  }

  // ---- lazy star index ----------------------------------------------------

  var list = document.getElementById('star-list');
  if (list) {
    var catalogUrl = list.getAttribute('data-catalog');
    var loaded = false;

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, function (ch) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
      });
    }

    function renderCatalog(payload) {
      var items = (payload && payload.constellations) || [];
      list.innerHTML = '';
      items.slice(0, 24).forEach(function (item) {
        var card = document.createElement('article');
        card.className = 'star-item';
        card.innerHTML =
          '<div><h3>' + escapeHtml(item.zh) + '</h3>' +
          '<span class="star-en">' + escapeHtml(item.en) + '</span>' +
          '<span class="star-note">' + escapeHtml(item.note) + '</span></div>' +
          '<span class="star-mag">' + Number(item.magnitude).toFixed(1) + ' 等</span>';
        list.appendChild(card);
      });
      list.dataset.state = 'ready';
      window.__guide = window.__guide || {};
      window.__guide.catalogReadyAt = performance.now();
    }

    function loadCatalog() {
      if (loaded) return;
      loaded = true;
      list.dataset.state = 'loading';
      list.innerHTML = '<p class="star-placeholder">正在取回星表 …</p>';
      fetch(catalogUrl, { credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(renderCatalog)
        .catch(function () {
          list.dataset.state = 'error';
          list.innerHTML = '<p class="star-error">星表加载失败，稍后再试。</p>';
        });
    }

    // If the eager entry already fetched and parsed the catalogue, use it now.
    if (window.__guideCatalog) {
      loaded = true;
      renderCatalog(window.__guideCatalog);
    } else if ('IntersectionObserver' in window) {
      var observer = new IntersectionObserver(function (entries) {
        if (entries.some(function (entry) { return entry.isIntersecting; })) {
          observer.disconnect();
          loadCatalog();
        }
      }, { rootMargin: '400px 0px' });
      observer.observe(list);
    } else {
      loadCatalog();
    }
  }

  window.__guide = window.__guide || {};
  window.__guide.coreVersion = CORE_VERSION;
})();
