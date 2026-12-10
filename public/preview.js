/* Isolated preview host logic. Loaded by /preview.html only. */
(function () {
  var root = document.getElementById('preview-root');
  var currentRequest = '';
  var zoom = 1;

  function intrinsicWidth(content) {
    if (content.tagName && content.tagName.toLowerCase() === 'svg' && content.viewBox && content.viewBox.baseVal) {
      var vb = content.viewBox.baseVal;
      if (vb.width > 0) {
        // Preserve the drawing's own aspect ratio regardless of container size.
        return Math.round((vb.width / vb.height || 1) * 260);
      }
    }
    return content.naturalWidth || 240;
  }

  function applyZoom() {
    var content = root && root.firstElementChild;
    if (!content) return;
    content.style.maxWidth = 'none';
    content.style.maxHeight = 'none';
    content.style.width = Math.round(intrinsicWidth(content) * zoom) + 'px';
    content.style.height = 'auto';
  }

  function send(message) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  }

  function stats(element, requestId) {
    var rect = element.getBoundingClientRect();
    var svgNode = element.tagName && element.tagName.toLowerCase() === 'svg'
      ? element
      : (element.querySelector ? element.querySelector('svg') : null);
    var textNodes = svgNode && svgNode.querySelectorAll ? svgNode.querySelectorAll('text') : [];
    var text = '';
    for (var i = 0; i < textNodes.length && text.length < 200; i++) {
      text += (textNodes[i].textContent || '') + ' ';
    }
    send({
      type: 'size',
      requestId: requestId,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      elementCount: svgNode ? svgNode.querySelectorAll('*').length : 0,
      textSample: text.trim().slice(0, 120)
    });
  }

  /*
   * Independent safety net behind the sanitizer: strip any attribute that can
   * execute or navigate, and remove every script element. DOM-parsed XML from
   * our sanitizer should never contain these, but defense in depth means a
   * tampered message still cannot act.
   */
  function scrub(node) {
    var elements = node.querySelectorAll
      ? [node].concat(Array.prototype.slice.call(node.querySelectorAll('*')))
      : [node];
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var attrs = Array.prototype.slice.call(el.attributes || []);
      for (var j = 0; j < attrs.length; j++) {
        var name = attrs[j].name.toLowerCase();
        var value = attrs[j].value || '';
        if (name.indexOf('on') === 0 || name === 'srcdoc' || name === 'formaction') {
          el.removeAttribute(attrs[j].name);
          continue;
        }
        if (name === 'href' || name === 'xlink:href' || name === 'src') {
          var safeValue = value.trim();
          var isLocalRef = safeValue.charAt(0) === '#';
          var isRaster = /^data\s*:\s*image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)\s*[;,]/i.test(safeValue);
          // Anything that is not an in-document reference or a raster data URI
          // would trigger a network fetch, so it is removed here as well.
          if (!isLocalRef && !isRaster) el.removeAttribute(attrs[j].name);
        }
      }
    }
    var scripts = node.querySelectorAll ? node.querySelectorAll('script') : [];
    for (var k = 0; k < scripts.length; k++) scripts[k].remove();
  }

  function renderAsDom(svg, requestId) {
    var doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    var parserError = doc.getElementsByTagName('parsererror')[0];
    if (parserError) {
      send({ type: 'error', requestId: requestId, message: '净化后的 SVG 仍存在解析错误' });
      return;
    }
    var svgEl = doc.documentElement;
    if (!svgEl || svgEl.nodeName.toLowerCase() !== 'svg') {
      send({ type: 'error', requestId: requestId, message: '预览内容不是 SVG 文档' });
      return;
    }
    scrub(svgEl);
    // importNode never runs scripts, and scrub has removed any script nodes.
    var imported = document.importNode(svgEl, true);
    root.replaceChildren(imported);
    applyZoom();
    requestAnimationFrame(function () {
      stats(imported, requestId);
    });
  }

  function renderAsImg(svg, requestId) {
    var doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    var parserError = doc.getElementsByTagName('parsererror')[0];
    if (parserError) {
      send({ type: 'error', requestId: requestId, message: '位图通道无法解析 SVG' });
      return;
    }
    var img = document.createElement('img');
    img.decoding = 'sync';
    var url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    img.onload = function () {
      stats(img, requestId);
      URL.revokeObjectURL(url);
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      send({ type: 'error', requestId: requestId, message: '位图通道无法解码 SVG' });
    };
    img.src = url;
    root.replaceChildren(img);
    applyZoom();
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'zoom') {
      var next = Number(data.zoom);
      if (isFinite(next) && next >= 0.25 && next <= 4) {
        zoom = next;
        applyZoom();
      }
      return;
    }
    if (data.type !== 'render') return;
    if (typeof data.svg !== 'string' || data.svg.length > 4 * 1024 * 1024) return;
    if (data.requestId === currentRequest) return;
    currentRequest = data.requestId;
    try {
      if (data.mode === 'img') renderAsImg(data.svg, data.requestId);
      else renderAsDom(data.svg, data.requestId);
    } catch (error) {
      send({ type: 'error', requestId: data.requestId, message: String((error && error.message) || error) });
    }
  });

  send({ type: 'ready' });
})();
