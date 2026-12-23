import type { PackageUploadResponse } from '../models.js';

/** The strengths a family's bots can play at, exactly as the server declares them. */
export type BotStrengthRange = NonNullable<PackageUploadResponse['botStrength']>;

/** What the table's package says about seating a bot at it. */
export interface BotSetup {
	/** The board's own bot names, as keys into its i18n bundle (see botNames.ts). */
	nameKeys: string[];
	/** null for a family whose bots have a single way of playing. */
	strength: BotStrengthRange | null;
}

/** How long a host waits in silence before being told that the options are still loading. */
export const BOT_SETUP_NOTICE_MS = 700;

/**
 * The table package as the "add a bot" dialog needs it: fetched once, shared by everybody who
 * asks while it is on its way, and asked for again after a failure rather than remembered as one.
 * It also keeps the strength the host chose last, for as long as the page lives.
 */
export class TableBotSetup {
	private setup: BotSetup | null = null;
	private pending: Promise<PackageUploadResponse | null> | null = null;
	private opening = false;
	private chosenStrength: number | undefined;

	constructor(private readonly fetchPackage: () => Promise<PackageUploadResponse | null>) {}

	/** Whether the package has already arrived. */
	get ready(): boolean {
		return this.setup !== null;
	}

	/** Empty until the package arrives, and for a board that declares none. */
	get nameKeys(): string[] {
		return this.setup?.nameKeys ?? [];
	}

	/** The strength the form starts on: the last one chosen here, or the family's own default. */
	get initialStrength(): number | undefined {
		return this.chosenStrength ?? this.setup?.strength?.default;
	}

	rememberStrength(elo: number | undefined): void {
		if (elo !== undefined) this.chosenStrength = elo;
	}

	load(): Promise<PackageUploadResponse | null> {
		this.pending ??= this.fetchPackage()
			.then(pkg => {
				if (pkg) this.setup = { nameKeys: pkg.botNames ?? [], strength: pkg.botStrength ?? null };
				return pkg;
			})
			.finally(() => { this.pending = null; });
		return this.pending;
	}

	/**
	 * Open the dialog with the strength this table's bots can play at. It opens in the same turn
	 * whenever it can: only then does the host's own gesture give the name box its focus and, on a
	 * phone, its keyboard. The one case that has to wait is a family KNOWN to have a strength whose
	 * package is still on its way, because a form without that field would quietly seat a bot of a
	 * strength nobody chose.
	 */
	async open(opts: {
		/** Whether this family's bots have a strength at all (see familyTraits). */
		needsStrength: boolean;
		show: (strength: BotStrengthRange | null) => void;
		/** After a wait: whether the chair is still there to be filled. */
		stillOffered: () => boolean;
		onSlow: () => void;
		onFailed: () => void;
	}): Promise<void> {
		if (this.setup || !opts.needsStrength) {
			opts.show(this.setup?.strength ?? null);
			return;
		}
		if (this.opening) return;
		this.opening = true;
		const notice = setTimeout(opts.onSlow, BOT_SETUP_NOTICE_MS);
		try {
			await this.load();
		} catch (error) {
			console.error('Could not load the bot options:', error);
		} finally {
			clearTimeout(notice);
			this.opening = false;
		}
		if (!opts.stillOffered()) return;
		const strength = (this.setup as BotSetup | null)?.strength;
		if (strength) opts.show(strength);
		else opts.onFailed();
	}
}
