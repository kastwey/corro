export type AnnouncementPriority = 'normal' | 'high';

/** Choose touch-first UI and guidance by the primary pointer, not screen size or browser name. */
export function prefersTouchInteraction(doc: Document): boolean {
	return doc.defaultView?.matchMedia?.('(pointer: coarse)').matches ?? false;
}

/**
 * Whether a screen reader here may drop what it is saying to read where the focus lands. VoiceOver
 * does, on a phone and on a Mac; JAWS and NVDA queue. A page cannot ask which one is running, so the
 * device decides: every touch screen, and every Mac.
 */
export function speechYieldsToFocus(doc: Document): boolean {
	const navigator = doc.defaultView?.navigator as PlatformNavigator | undefined;
	return prefersTouchInteraction(doc)
		|| /^mac/i.test(navigator?.userAgentData?.platform || navigator?.platform || '');
}

/**
 * A translator that takes the `<key>_touch` wording on a touch screen, where there is one: a line that
 * names keys is no use without a keyboard. A missing key comes back as itself.
 */
export function touchWording(
	translate: (key: string, vars?: any) => string,
): (key: string, vars?: any) => string {
	return (key, vars) => {
		if (!prefersTouchInteraction(document)) return translate(key, vars);
		const touch = translate(`${key}_touch`, vars);
		return touch === `${key}_touch` ? translate(key, vars) : touch;
	};
}

/**
 * The role of a surface whose arrows do something: a board, a roster. A keyboard screen reader hands
 * those keys over inside an application. A touch screen has no arrows, and there VoiceOver only reads
 * the application as one more stop before what is inside it.
 */
export function surfaceRole(doc: Document): 'application' | 'group' {
	return prefersTouchInteraction(doc) ? 'group' : 'application';
}

/** The same, for the surfaces the page already comes with. */
export function easeStaticSurfaces(doc: Document): void {
	doc.querySelectorAll('[role="application"]').forEach(surface => surface.setAttribute('role', surfaceRole(doc)));
}

type AriaNotify = (text: string, options: { priority: AnnouncementPriority }) => void;
type NotifySource = { ariaNotify?: AriaNotify };
type FeaturePolicyProbe = { features?: () => string[]; allowsFeature: (name: string) => boolean };
type NotificationDocument = Document & NotifySource & {
	permissionsPolicy?: FeaturePolicyProbe;
	featurePolicy?: FeaturePolicyProbe;
};
type PlatformNavigator = Navigator & { userAgentData?: { platform?: string } };

/**
 * Find the callable API in this document rather than guessing from browser versions.
 * ChromeOS is a documented exception: Chromium exposes the API but does not speak it.
 * https://developer.mozilla.org/en-US/docs/Web/API/Document/ariaNotify#browser_compatibility
 *
 * A modal needs a source inside its accessible subtree. If it cannot provide one, the
 * caller must use the live region already hosted inside the dialog.
 */
export function getAriaNotify(document: Document, host: HTMLElement | null): AriaNotify | undefined {
	const doc = document as NotificationDocument;
	if (typeof doc.ariaNotify !== 'function') return undefined;
	const navigator = doc.defaultView?.navigator as PlatformNavigator | undefined;
	if (navigator?.userAgentData?.platform === 'Chrome OS' || /\bCrOS\b/.test(navigator?.userAgent ?? '')) return undefined;

	const policy = doc.permissionsPolicy ?? doc.featurePolicy;
	// Only query a recognized feature: an unknown feature also returns false.
	if (policy?.features?.().includes('aria-notify') && !policy.allowsFeature('aria-notify')) return undefined;

	const source = host ?? doc;
	const notify = (source as NotifySource).ariaNotify;
	return source.isConnected && typeof notify === 'function' ? notify.bind(source) : undefined;
}