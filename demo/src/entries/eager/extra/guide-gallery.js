/* Plan A optional module: gallery helpers.
   Only plan A loads this up front; plan B's gallery needs no script. */
(function gallery() {
  function toCard(item, index) {
    return {
      id: 'support-' + (index + 1),
      title: item.title || '现场速记 ' + (index + 1),
      alt: item.alt || '',
      src: item.src || ''
    };
  }
  window.__guideGallery = {
    normalize: function (items) {
      return (items || []).map(toCard);
    }
  };
})();
