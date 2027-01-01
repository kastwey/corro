// languageRedirect.ts — sends a player to their language from the default-language page.
//
// Only the default page names this script (localizePages.js adds it at build time): from `/es/`
// there is nothing to redirect to, and a redirect on both would loop. The saved choice wins;
// failing that, the browser's own language, so a Spanish speaker's FIRST visit is not in English.
// Both are read here in the browser rather than negotiated on the server, and that is what keeps
// `/` indexable: a crawler sends no cookie and reports English, so it is never redirected.
//
// `location.replace` leaves no history entry, so Back does not bounce the player straight in again.
//
// A CLASSIC script, first in <head>, so it runs before anything is painted; a file of its own
// because the site's Content-Security-Policy allows no inline script. The build passes what it
// knows through data attributes: data-default-locale, data-locales (comma separated) and
// data-route (the page's own route, empty for the lobby). No imports or exports here, or the
// compiler would emit a module.
(() => {
	try {
		const settings = (document.currentScript as HTMLScriptElement | null)?.dataset ?? {};
		const locales = (settings.locales ?? '').split(',');
		const route = settings.route ? `/${settings.route}/` : '/';
		const saved = /(?:^|;\s*)corro_language=([^;]*)/.exec(document.cookie);
		const lang = saved ? decodeURIComponent(saved[1]) : (navigator.language || '').slice(0, 2);
		if (lang && lang !== settings.defaultLocale && locales.includes(lang)) {
			location.replace(`/${lang}${route}${location.search}${location.hash}`);
		}
	} catch { /* stay on the default page */ }
})();
