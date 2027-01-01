// languageBeforePaint.ts — the board's language, resolved before its first paint.
//
// A screen reader picks its voice from <html lang>, so it must never be wrong even briefly — and
// it is the one part of localization that CAN be resolved synchronously, since the strings
// themselves are fetched. i18nBinder re-applies the same value once those arrive.
//
// This is a CLASSIC script, loaded by a plain <script src> in <head>: that blocks rendering the
// way the inline block it replaces did, which a module would not. It is a file of its own because
// the site's Content-Security-Policy allows no inline script. It must stay free of imports and
// exports, or the compiler would emit a module.
(() => {
	try {
		const saved = /(?:^|;\s*)corro_language=([^;]*)/.exec(document.cookie);
		let lang = saved ? decodeURIComponent(saved[1]) : '';
		if (lang !== 'en' && lang !== 'es') {
			lang = (navigator.language || 'en').startsWith('es') ? 'es' : 'en';
		}
		document.documentElement.lang = lang;
	} catch { /* the binder sets it again once the strings load */ }
})();
