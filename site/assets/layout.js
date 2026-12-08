/*
 * layout.js —— 「版式说明」独立页面的脚本
 * 与 dictionary.js 没有任何模块/函数依赖，只共用 recorder.js 的同一套记录方式。
 * 负责：目录滚动高亮(scroll-spy)、目录点击平滑滚动、返回词典按钮。
 */
(function () {
  'use strict';
  var REC = window.LabRecorder;

  REC.log('layout:module-exec', { script: 'assets/layout.js' });

  function initLayout() {
    REC.log('layout:init', { trigger: 'bootstrap' });

    var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.toc-link'));
    var sections = tocLinks.map(function (a) {
      return document.querySelector(a.getAttribute('href'));
    }).filter(Boolean);

    // 目录点击：只做页内滚动，不写 hash、不新增历史条目（保证后退=回到词典页）
    tocLinks.forEach(function (link) {
      link.addEventListener('click', function (e) {
        var target = document.querySelector(link.getAttribute('href'));
        if (!target) return;
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        REC.log('layout:toc-click', { target: link.getAttribute('href') });
      });
    });

    // scroll-spy：高亮当前章节
    var ticking = false;
    function spy() {
      ticking = false;
      var pos = window.scrollY + 140;
      var currentId = sections.length ? sections[0].id : null;
      sections.forEach(function (sec) {
        if (sec.offsetTop <= pos) currentId = sec.id;
      });
      tocLinks.forEach(function (a) {
        a.classList.toggle('toc-active', a.getAttribute('href') === '#' + currentId);
      });
    }
    window.addEventListener('scroll', function () {
      if (!ticking) { requestAnimationFrame(spy); ticking = true; }
    }, { passive: true });
    spy();

    var backBtn = document.getElementById('back-to-dict');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        REC.log('layout:back-button-click', { mode: 'history.back' });
        // 优先走浏览器历史后退——这正是实验要检验的路径
        if (window.history.length > 1) {
          window.history.back();
        } else {
          window.location.href = 'index.html'; // 直接打开本页时的兜底
        }
      });
    }

    document.getElementById('layout-ready') && (document.getElementById('layout-ready').textContent = '版式脚本已初始化');
    window.__LAYOUT_LAB__ = {
      ready: true,
      pv: REC.pageViewId,
      snapshot: function () {
        return { ready: true, pv: REC.pageViewId, scrollY: Math.round(window.scrollY), activeToc: document.querySelector('.toc-link.toc-active') && document.querySelector('.toc-link.toc-active').getAttribute('href') };
      }
    };
  }

  initLayout();
})();
