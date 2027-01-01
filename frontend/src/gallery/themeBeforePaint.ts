// themeBeforePaint.ts — the gallery's theme, applied before its first paint: a dark-theme
// reviewer must not see the page flash light, and the Axe audit of the first settled state must
// see the real theme.
//
// A CLASSIC script loaded by a plain <script src> in <head> (render-blocking, as the inline block
// it replaces was); a file of its own because the Content-Security-Policy allows no inline
// script. No imports or exports here, or the compiler would emit a module.
(() => {
	try {
		const stored = localStorage.getItem('corro-theme');
		const theme = stored === 'dark' || stored === 'light'
			? stored
			: (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
		document.documentElement.setAttribute('data-theme', theme);
	} catch { /* the toggle applies it once the script runs */ }
})();
