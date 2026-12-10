/* Plan A optional module: page instrumentation.
   Plan A loads it eagerly; plan B does not load it at all. */
(function analytics() {
  var marks = {};
  window.__guideAnalytics = {
    mark: function (name) {
      marks[name] = performance.now();
      return marks[name];
    },
    marks: function () {
      return marks;
    }
  };
})();
