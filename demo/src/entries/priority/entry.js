'use strict';

/* Plan B — priority-correct entry.

   Nothing optional is fetched up front. The <head> already hints the key figure
   at high priority and the next screenful's thumbnails at low priority; here we
   only reinforce the key figure and prime its decode. The high-resolution plate
   is fetched exactly when the reader opens the detail layer (see guide-core.js). */

(function main() {
  var hero = document.getElementById('hero-poster');

  // The only resource asked for on arrival besides the document and stylesheet
  // is the key figure itself, at high priority. plan B never touches the hires
  // plate until the reader opens the detail.
  if (hero) {
    hero.fetchPriority = 'high';
    hero.classList.add('is-key-figure');
  }

  // Prime the decode of the low-res poster; the hires plate is not touched.
  if (hero && 'decode' in hero) {
    hero.decode().catch(function () {});
  }

  window.__guide = window.__guide || {};
  window.__guide.entry = 'priority';
})();
