// i18nBinder.ts - Automatic translation system with i18next
// Support for import and UMD

declare global {
	interface Window {
	i18next: any;
	}
}

export interface I18nConfig {
	defaultLanguage: string;
	supportedLanguages: string[];
	resourcesPath: string;
}

const unsafeTranslationKeys = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Top-level namespaces of the app's own bundle that a package has no business in: the lobby, the
 * account and table pages, the privacy text, the operator's branding, server error messages. A
 * package bundle is merged OVER the app's, so without this an uploaded package could reword any
 * of them for everybody at its table (and for anybody who merely looks the table up in the lobby).
 *
 * `game` is deliberately absent: a package legitimately renames game vocabulary and announcements
 * there, so those strings are untrusted wherever they are displayed and every HTML sink escapes
 * them (`htmlSinks.test.ts` keeps it that way).
 */
export const ENGINE_ONLY_NAMESPACES: ReadonlySet<string> = new Set([
	'accessibility', 'account', 'branding', 'common', 'footer', 'language', 'lobby', 'privacyPage',
	'serverErrors', 'session', 'table',
]);

function copyTranslationTree(value: unknown, refused: ReadonlySet<string>): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

	const safe: Record<string, unknown> = Object.create(null);
	for (const [key, child] of Object.entries(value)) {
	if (refused.has(key)) continue;
	if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') {
		safe[key] = child;
	} else if (child && typeof child === 'object' && !Array.isArray(child)) {
		safe[key] = copyTranslationTree(child, unsafeTranslationKeys);
	}
	}
	return safe;
}

/**
 * Copies a package translation tree while dropping keys that can mutate object prototypes (at
 * every depth) and the engine-only namespaces (at the root, where they are namespaces).
 */
export function sanitizePackageTranslations(value: unknown): Record<string, unknown> {
	return copyTranslationTree(value, new Set([...unsafeTranslationKeys, ...ENGINE_ONLY_NAMESPACES]));
}

/**
 * The language cookie as written to `document.cookie`. `SameSite=Lax` keeps it off cross-site
 * subrequests, and on an https page it is `Secure` so it never travels over plain http. (A page
 * served over http, as in local development, cannot set a Secure cookie at all.)
 */
export function languageCookie(name: string, language: string, expires: Date, secure: boolean): string {
	return `${name}=${encodeURIComponent(language)}; expires=${expires.toUTCString()}; path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export class I18nBinder {
	private initialized = false;
	private currentLanguage = 'en';
	private i18next: any = null;
	private readonly LANGUAGE_COOKIE = 'corro_language';

	/**
	* The active board's currency symbol, used by the `money` interpolation formatter
	* (`{{amount, money}}`). Defaults to "€" until a board loads (lobby/pre-game).
	*/
	private moneySymbol = '€';
	/**
	* Board-vocabulary variables made available to EVERY translation (the currency symbol and the
	* board's terminology: holding, free parking, transit, utility…). Merged into both tSync() and the
	* data-i18n DOM path so a generic app string can say "{{holding}}"/"{{currency}}" and get the board's
	* own word without any per-board announcement override. Set via {@link setBoardContext}.
	*/
	private defaultVars: Record<string, string> = { currency: '€', currencyName: 'euros' };

	/**
	* Installs the active board's vocabulary so every translation resolves `{{currency}}`, the
	* `money` formatter, and the terminology variables ({{holding}}, {{transit}}…). Caller derives the
	* values from the game state (see boardVocabulary.ts); passing `undefined` keeps the default.
	*/
	setBoardContext(moneySymbol: string, vars: Record<string, string>): void {
	this.moneySymbol = moneySymbol || '€';
	this.defaultVars = { ...vars, currency: this.moneySymbol };
	}

	/** Formats an amount with the active board's currency symbol (the `money` interpolation format). */
	private formatMoney(value: unknown): string {
	return `${String(value)}${this.moneySymbol}`;
	}

	/** Public money formatter for strings built in TS (not via i18n), e.g. board square labels. */
	money(value: number | string): string {
	return this.formatMoney(value);
	}

	/** Formats a number with the active UI locale (English is the source/default locale). */
	formatNumber(value: number): string {
	return value.toLocaleString(this.currentLanguage);
	}
  
	constructor(private config: I18nConfig = {
	defaultLanguage: 'en',
	supportedLanguages: ['en', 'es'],
	// Beside this module, so the strings are of the same build and kept by the browser like it.
	resourcesPath: new URL('./i18n/locales', import.meta.url).href
	}) {}

	/**
	* Gets the language from cookie
	*/
	private getLanguageFromCookie(): string | null {
	const cookies = document.cookie.split(';');
	for (const cookie of cookies) {
		const [name, value] = cookie.trim().split('=');
		if (name === this.LANGUAGE_COOKIE) {
		return decodeURIComponent(value);
		}
	}
	return null;
	}

	/**
	* Saves the language to cookie (valid for 1 year)
	*/
	private saveLanguageToCookie(language: string): void {
	const expires = new Date();
	expires.setFullYear(expires.getFullYear() + 1);
	document.cookie = languageCookie(this.LANGUAGE_COOKIE, language, expires, window.location.protocol === 'https:');
	}

	/**
	* Records a player's language choice without touching the page they are on.
	*
	* The lobby switches language by navigating to that language's own pre-translated page, so
	* retranslating the page it is about to leave would only buy a visible flicker. The cookie still
	* has to be written BEFORE the navigation: the root page redirects by cookie, so a stale one
	* would bounce a player who just asked for English straight back into Spanish.
	*/
	rememberLanguage(language: string): void {
	if (!this.config.supportedLanguages.includes(language)) {
		console.warn(`Language ${language} is not supported`);
		return;
	}
	this.saveLanguageToCookie(language);
	}

	/**
	* Detects the initial language: cookie > browser > default
	*/
	private detectInitialLanguage(): string {
	// 0. The page's OWN declaration wins. A pre-translated page (the lobby, built per language)
	// already carries its language in <html lang>, and the board's pre-paint script puts the
	// player's there. Guessing again from the cookie or the browser could disagree with the text
	// actually on screen and re-translate a page that was already right — the very flicker this
	// whole path exists to remove.
	const declared = document.documentElement.lang;
	if (declared && this.config.supportedLanguages.includes(declared)) {
		return declared;
	}

	// 1. Then the player's saved choice
	const cookieLanguage = this.getLanguageFromCookie();
	if (cookieLanguage && this.config.supportedLanguages.includes(cookieLanguage)) {
		return cookieLanguage;
	}

	// 2. Then detect browser language
	const browserLanguage = navigator.language.substring(0, 2);
	if (this.config.supportedLanguages.includes(browserLanguage)) {
		return browserLanguage;
	}

	// 3. Finally use default language
	return this.config.defaultLanguage;
	}

	/**
	* Gets the i18next instance (UMD or ES6)
	*/
	private async getI18next(): Promise<any> {
	if (this.i18next) return this.i18next;

	// Detect if we're in a module environment or UMD
	if (typeof window !== 'undefined' && window.i18next) {
		// UMD environment (script tag)
		this.i18next = window.i18next;
		return this.i18next;
	} else {
		// ES6 modules environment
		try {
		const i18nextModule = await import('i18next');
		this.i18next = i18nextModule.default;
		return this.i18next;
		} catch (error) {
		console.error('Failed to import i18next:', error);
		throw error;
		}
	}
	}

	/**
	* Initializes i18next with the configuration
	*/
	async init(): Promise<void> {
	if (this.initialized) return;

	try {
		const i18next = await this.getI18next();
	  
		// Detect initial language
		const initialLanguage = this.detectInitialLanguage();
	  
		// Load translation resources
		const resources: any = {};
	  
		// In PARALLEL: these are independent files, and fetching them one after another doubled
		// the time the page spends withholding its text.
		await Promise.all(this.config.supportedLanguages.map(async lang => {
		try {
			const response = await fetch(`${this.config.resourcesPath}/${lang}.json`);
			if (response.ok) {
			resources[lang] = { translation: await response.json() };
			}
		} catch (error) {
			console.warn(`Failed to load translations for ${lang}:`, error);
		}
		}));

		await i18next.init({
		lng: initialLanguage,
		fallbackLng: this.config.defaultLanguage,
		resources,
		interpolation: {
			escapeValue: false, // Call sites use textContent or explicitly escape interpolated values.
			// `{{amount, money}}` renders the value with the active board's currency symbol, so the
			// app strings stay generic and the board supplies the symbol (no per-board overrides).
			format: (value: unknown, format?: string) => format === 'money' ? this.formatMoney(value) : String(value),
		}
		});

		this.currentLanguage = initialLanguage;
		this.initialized = true;
	  
		console.debug(`i18next initialized successfully with language: ${initialLanguage}`);
	} catch (error) {
		console.error('Failed to initialize i18next:', error);
		throw error;
	}
	}

	/**
	* Merges an uploaded package's own translations over the app's, so a package game can use its
	* own i18n keys (group names, square/card text…). Fetches /api/packages/{token}/i18n/{lang} for
	* each supported language and adds it to the 'translation' namespace; outside the engine-only
	* namespaces (see ENGINE_ONLY_NAMESPACES), which are dropped, package keys win on
	* conflict. Safe to call once the game's package token is known.
	*/
	async loadPackageResources(token: string): Promise<void> {
	const i18next = await this.getI18next();
	await Promise.all(this.config.supportedLanguages.map(async lang => {
		try {
		const response = await fetch(`/api/packages/${encodeURIComponent(token)}/i18n/${encodeURIComponent(lang)}`);
		if (!response.ok) return; // package ships no file for this language
		const json = sanitizePackageTranslations(await response.json());
		i18next.addResourceBundle(lang, 'translation', json, true /* deep merge */, true /* overwrite */);
		} catch (error) {
		console.debug('[i18n] package resources load failed for', lang, error);
		}
	}));
	}

	/**
	* Applies translations to all elements with data-i18n in the DOM
	*/
	async applyI18n(container: Element | Document = document): Promise<void> {
	if (!this.initialized) {
		console.warn('i18next not initialized. Call init() first.');
		return;
	}

	const i18next = await this.getI18next();

	// Update the HTML lang attribute
	document.documentElement.lang = this.currentLanguage;

	// Find elements with data-i18n for text content
	const textElements = container.querySelectorAll('[data-i18n]');
	textElements.forEach(element => {
		const key = element.getAttribute('data-i18n');
		if (key) {
		const translation = i18next.t(key, this.defaultVars);
		if (translation !== key) { // Only apply if translation was found
			if (element.tagName === 'TITLE') {
			// For the title, also update document.title
			element.textContent = translation;
			document.title = translation;
			} else {
			element.textContent = translation;
			}
		}
		}
	});

	// Find elements with data-i18n-attr:* for attributes
	const attrElements = container.querySelectorAll('*');
	let attrCount = 0;
	attrElements.forEach(element => {
		// NamedNodeMap is array-like but not iterable under this lib target.
		for (const attr of Array.from(element.attributes)) {
		if (attr.name.startsWith('data-i18n-attr:')) {
			const targetAttr = attr.name.replace('data-i18n-attr:', '');
			const key = attr.value;

			const translation = i18next.t(key, this.defaultVars);
			if (translation !== key) { // Only apply if translation was found
			element.setAttribute(targetAttr, translation);
			attrCount++;
			}
		}
		}
	});

	// Some first-paint copy has an English HTML fallback but must not enter the visual or
	// accessibility tree before the player's locale is known. Reveal these elements only after
	// this complete translation pass; if a resource is unavailable, their readable fallback is
	// still revealed instead of leaving the interface permanently blank.
	container.querySelectorAll<HTMLElement>('[data-i18n-defer]').forEach(element => {
		element.hidden = false;
		element.removeAttribute('data-i18n-defer');
	});

	console.debug(`Applied translations for language: ${this.currentLanguage} (${textElements.length} text elements, ${attrCount} attributes)`);
	}

	/*
	 * There is NO changeLanguage() and no `languageChanged` event, deliberately.
	 *
	 * A language is not a setting this app switches at runtime: each page is BUILT in its own
	 * language and served already translated (see languageUrl.ts, localizePages.js), and the
	 * language in force is read from the page's own <html lang> ahead of any cookie. Choosing a
	 * language is therefore navigation — `rememberLanguage()` records it and the player lands on
	 * the page for it, where everything is right by construction.
	 *
	 * Retranslating in place could only ever have been asked to change X to X, so the event fired
	 * for a change that had not happened and everything listening for it repainted identical text.
	 * If in-place switching is ever wanted, it needs building on purpose — not restoring from here.
	 */

	/**
	* Gets a translation directly (for use in JavaScript)
	*/
	async t(key: string, options?: any): Promise<string> {
	if (!this.initialized) {
		console.warn('i18next not initialized. Call init() first.');
		return key;
	}
	const i18next = await this.getI18next();
	const result = i18next.t(key, { ...this.defaultVars, ...options });
	return typeof result === 'string' ? result : key;
	}

	/**
	* Synchronous version of t() - requires i18next to be initialized
	* Uses window.i18next directly if available
	*/
	tSync(key: string, options?: any): string {
	const i18next = window.i18next;
	if (!i18next?.t) {
		console.warn('i18next not available for sync translation');
		return key;
	}
	// Merge the board vocabulary so every string can reference {{currency}}/{{holding}}/… ; explicit
	// options win on conflict.
	const result = i18next.t(key, { ...this.defaultVars, ...options });
	return typeof result === 'string' ? result : key;
	}

	/**
	* Localizes color names (synchronous version)
	*/
	localizeColor(raw?: string): string {
	if (!raw) return '';
	const clean = String(raw).toLowerCase().replace(/[^a-z]/g, '');
	const key = `game.color_${clean}`;
	const translated = this.tSync(key);
	if (translated !== key) return translated;
	return String(raw).replace(/[-_]/g, ' ');
	}

	/**
	* Gets the current language
	*/
	getCurrentLanguage(): string {
	return this.currentLanguage;
	}

	/**
	* Gets the supported languages
	*/
	getSupportedLanguages(): string[] {
	return this.config.supportedLanguages;
	}

	/**
	* Observes DOM changes and automatically applies translations to new elements
	*/
	// Kept async so the caller's await chain during startup reads uniformly.
	// eslint-disable-next-line @typescript-eslint/require-await
	async observeDOM(): Promise<void> {
	if (!this.initialized) {
		console.warn('i18next not initialized. Call init() first.');
		return;
	}

	const observer = new MutationObserver((mutations) => {
		mutations.forEach((mutation) => {
		if (mutation.type === 'childList') {
			mutation.addedNodes.forEach((node) => {
			if (node.nodeType === Node.ELEMENT_NODE) {
				void this.applyI18n(node as Element);
			}
			});
		}
		});
	});

	observer.observe(document.body, {
		childList: true,
		subtree: true
	});

	console.debug('DOM observer started for automatic translations');
	}
}

// Shared global instance.
export const i18nBinder = new I18nBinder();

// Async convenience functions for global use.
export const t = async (key: string, options?: any) => await i18nBinder.t(key, options);
export const applyI18n = async (container?: Element | Document) => await i18nBinder.applyI18n(container);

// Synchronous functions for use in code that cannot be async
export const tSync = (key: string, options?: any) => i18nBinder.tSync(key, options);
export const localizeColor = (raw?: string) => i18nBinder.localizeColor(raw);
/** Formats an amount with the active board's currency symbol (for TS-built strings). */
export const money = (value: number | string) => i18nBinder.money(value);

/**
* Translates a server error code to a human-readable message using i18n.
* If the code is UPPERCASE_WITH_UNDERSCORES, looks up serverErrors.{CODE}.
* If not a recognized code, returns the original message (legacy).
*/
export const translateServerError = async (errorCode: string): Promise<string> => {
	// If it's a known error code (UPPERCASE_WITH_UNDERSCORES), translate it
	if (/^[A-Z_]+$/.test(errorCode)) {
	const translated = await i18nBinder.t(`serverErrors.${errorCode}`);
	// If translation was found, use it; otherwise return the code
	return translated !== `serverErrors.${errorCode}` ? translated : errorCode;
	}
	// If not a code, return the message as-is (for legacy errors)
	return errorCode;
};

/**
* Synchronous version of translateServerError for cases where async cannot be used.
* Uses window.i18next directly if available.
*/
export const translateServerErrorSync = (errorCode: string): string => {
	// If it's a known error code (UPPERCASE_WITH_UNDERSCORES), translate it
	if (/^[A-Z_]+$/.test(errorCode)) {
	const i18next = window.i18next;
	if (i18next?.t) {
		const key = `serverErrors.${errorCode}`;
		const translated = i18next.t(key);
		return translated !== key ? translated : errorCode;
	}
	return errorCode;
	}
	// If not a code, return the message as-is
	return errorCode;
};
