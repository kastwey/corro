import { hasShakePermissionPrompt, listenForShake, requestShakePermission } from './shakeGesture.js';

type ToggleResult = 'enabled' | 'disabled' | 'denied';
type ShakePreference = 'enabled' | 'disabled';
const preferenceKey = 'corro-shake-actions';

function readPreference(): ShakePreference | undefined {
	try {
		const saved = localStorage.getItem(preferenceKey);
		if (saved === 'enabled' || saved === 'disabled') return saved;
	} catch { /* Storage may be unavailable; the control still works for this visit. */ }
}

function savePreference(value: ShakePreference): void {
	try { localStorage.setItem(preferenceKey, value); }
	catch { /* Keep the current visit's setting. */ }
}

function newDiagnostic() {
	return { phase: 'disabled' as ToggleResult | 'pending', events: 0, samples: 0, blocked: 0, passed: 0 };
}

/** A saved choice survives reload. An existing browser grant is the default, not an override. */
export class ShakeRoll {
	private stop: (() => void) | undefined;
	private permissionPending = false;
	private manualChoice = false;
	private restoring?: Promise<void>;
	private diagnostic = newDiagnostic();

	constructor(private readonly advanceTurn: () => boolean, private readonly debug = false) {}

	get enabled(): boolean { return !!this.stop; }
	get status() { return { ...this.diagnostic }; }

	restore(): Promise<void> {
		return this.restoring ??= this.restorePreference();
	}

	private async restorePreference(): Promise<void> {
		const preference = readPreference();
		if (preference === 'disabled' || this.manualChoice) return;
		if (!hasShakePermissionPrompt()) {
			// An exposed motion API alone is not evidence of consent. Require a previous opt-in.
			if (preference === 'enabled') this.enable();
			return;
		}
		// A match can start immediately after a tap. Wait until there is no transient user
		// activation so this can recover a prior grant but cannot show a new permission prompt.
		while (!this.manualChoice && navigator.userActivation?.isActive) {
			await new Promise(resolve => setTimeout(resolve, 250));
		}
		if (this.manualChoice || navigator.userActivation?.isActive !== false) return;
		if (await requestShakePermission()) this.adoptGrant();
	}

	/** The person let this site read the motion, here or for another gesture of it. */
	adoptGrant(): void {
		// Without a prompt nobody was asked, so there is no answer to adopt.
		if (hasShakePermissionPrompt() && !this.manualChoice && readPreference() !== 'disabled') this.enable();
	}

	private enable(): void {
		if (this.stop) return;
		this.stop = listenForShake(() => {
			if (this.advanceTurn()) {
				if (this.debug) this.diagnostic.passed++;
			} else if (this.debug) this.diagnostic.blocked++;
		}, this.debug ? { onMotion: reading => {
			this.diagnostic.events++;
			if (reading) this.diagnostic.samples++;
		} } : {});
		this.diagnostic.phase = 'enabled';
	}

	async toggle(): Promise<ToggleResult | undefined> {
		if (this.permissionPending) return;
		this.manualChoice = true;
		if (this.stop) {
			this.stop();
			this.stop = undefined;
			savePreference('disabled');
			this.diagnostic.phase = 'disabled';
			return 'disabled';
		}
		this.permissionPending = true;
		this.diagnostic = newDiagnostic();
		this.diagnostic.phase = 'pending';
		try {
			if (!await requestShakePermission()) {
				this.diagnostic.phase = 'denied';
				return 'denied';
			}
			this.enable();
			savePreference('enabled');
			return 'enabled';
		} finally {
			this.permissionPending = false;
		}
	}
}
