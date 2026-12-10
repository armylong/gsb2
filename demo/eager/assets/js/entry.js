'use strict';

/* Plan A — "preload everything" entry.

   Runs as a deferred classic script after guide-core.js. The <link> preloads in
   <head> have already queued the high-resolution plate, the four field-note
   thumbnails and the star catalogue at high priority. Here we add the module
   bundle, and we also assign the detail plate's src immediately - the reader
   has not clicked anything yet, but the picture is already being downloaded.

   The key figure itself is a plain <img>: same High label as the preloaded
   batch, but it is only discovered when the parser reaches it, and by then the
   optional bundle already owns the chunky slow pipe. That late-in-queue position
   is the behaviour this entry reproduces. */

(function main() {
  var BASE = '/eager/';
  var detailImage = document.getElementById('detail-image');

  function loadModule(name) {
    var script = document.createElement('script');
    script.src = BASE + 'assets/js/extra/' + name;
    script.async = false;
    document.head.appendChild(script);
  }

  // The optional code bundle, requested before first paint.
  ['guide-motion.js', 'guide-gallery.js', 'guide-analytics.js'].forEach(loadModule);

  // The detail plate is wired up now, not on click. Click only reveals it.
  if (detailImage) {
    detailImage.src = detailImage.getAttribute('data-hires');
    detailImage.setAttribute('data-preloaded', 'yes');
  }

  // Parse the catalogue up front rather than when the reader scrolls to it.
  fetch(BASE + 'assets/data/constellation-catalog.json', { priority: 'high' })
    .then(function (res) { return res.json(); })
    .then(function (payload) {
      window.__guideCatalog = payload;
    })
    .catch(function () {});

  window.__guide = window.__guide || {};
  window.__guide.entry = 'eager';
})();
