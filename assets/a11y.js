/* Shared accessibility enhancements: skip link, main landmark, visible keyboard focus,
   reduced motion, and accessible names for unlabeled form controls. */
(function () {
  var css = document.createElement('style');
  css.textContent =
    '.ll-skip{position:absolute;left:8px;top:-48px;z-index:100000;background:#0b3d91;color:#fff;padding:10px 16px;border-radius:8px;font:600 14px system-ui,sans-serif;text-decoration:none}' +
    '.ll-skip:focus{top:8px}' +
    'a:focus-visible,button:focus-visible,[role=button]:focus-visible,[tabindex]:focus-visible,summary:focus-visible{outline:2px solid #2d6cdf;outline-offset:2px}' +
    'input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid #2d6cdf!important;outline-offset:1px}' +
    '@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}';
  document.head.appendChild(css);

  function init() {
    var main = document.querySelector('main,[role=main]');
    if (!main) {
      main = document.querySelector('.container,.content,.wrap,#app,#content') || document.querySelector('section,article');
      if (main && !main.getAttribute('role')) main.setAttribute('role', 'main');
    }
    if (main) {
      if (!main.id) main.id = 'main-content';
      if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
      var skip = document.createElement('a');
      skip.className = 'll-skip'; skip.href = '#' + main.id; skip.textContent = 'Skip to main content';
      document.body.insertBefore(skip, document.body.firstChild);
    }
    labelControls(document);
  }

  function labelControls(root) {
    var els = root.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.labels && el.labels.length)) continue;
      var name = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name');
      if (name) el.setAttribute('aria-label', name);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  // dynamic UIs (modals, rendered tables) add controls later
  if (window.MutationObserver) {
    var t;
    new MutationObserver(function () { clearTimeout(t); t = setTimeout(function () { labelControls(document); }, 200); })
      .observe(document.documentElement, { childList: true, subtree: true });
  }
})();
