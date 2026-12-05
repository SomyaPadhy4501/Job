// Paints the saved light/dark choice before the app loads, so a dark-mode
// visit never flashes white. A file, not an inline script: the CSP allows
// only scripts from this origin. Keep in step with src/theme.js.
(function () {
  try {
    var mode = localStorage.getItem('jb-appearance');
    if (mode !== 'light' && mode !== 'dark') {
      mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-appearance', mode);
  } catch (e) {
    // Storage blocked: the light theme paints.
  }
})();
