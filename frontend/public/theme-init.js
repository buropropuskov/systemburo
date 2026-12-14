// Синхронно до первой отрисовки. Набор тем сверяется с реестром в theme.spec.js.
(function () {
  try {
    var stored = localStorage.getItem('app-theme');
    var known = ['light', 'dark', 'glass-light', 'glass-dark'];
    if (known.indexOf(stored) !== -1) {
      document.documentElement.setAttribute('data-theme', stored);
    }
  } catch (e) {
    // localStorage недоступен - остаётся светлая из атрибута на <html>.
  }
})();
