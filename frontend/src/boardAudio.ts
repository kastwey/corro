/**
 * The game page's sound plumbing: unlocking the AudioContext on the first gesture, keeping it
 * awake across background tabs, loading the earcons, the mute toggle and the button a silent
 * phone shows, and the two cues the board itself plays (the cursor and the token hop).
 * Owns whether sound is loaded and unlocked, and what a token hop sounds like.
 */
import { AUDIO_UNLOCK_EVENTS, audioRepair, shouldResumeAudioContext, tokenHopCue } from './audioGating.js';
import { gameManager } from './gameManager.js';
import { soundManager, playSound } from './sound.js';
import { soundEvents } from './soundEvents.js';

/** What the sound needs from the game page. */
export interface BoardAudioDeps {
	/** Whether this is a touch screen, as the page decided when it started. */
	touch: boolean;
	/** Say a game line at once (its full translation key). */
	announce: (key: string) => void;
}

export interface BoardAudio {
	/** Never mutes: any touch may have unlocked the audio by the time the button's click arrives. */
	unlockSound: () => void;
	toggleSound: () => void;
	refreshSoundUnlock: () => void;
	/** Hands over the button that asks for sound on a silent phone, once the header has one. */
	showUnlockWith: (show: (needed: boolean) => void) => void;
	/** Starts listening for the gestures and page changes that unlock or repair the audio. */
	attach: () => void;
	/** The cursor's earcon, panned and pitched by where the square is on the grid. */
	playSquareCue: (square: { x: number; y: number }, gridSize: number) => Promise<void>;
	/** The "move token" earcon of one hop; silent until the sounds are loaded. */
	playTokenHop: () => void;
}

export function createBoardAudio(deps: BoardAudioDeps): BoardAudio {
	const { touch } = deps;
	// Plays the "move token" earcon as a travelling token lands on each square. Wired to the
	// real sound once audio is initialised; a no-op until then.
	let playTokenHopSound: () => void = () => {};

	// Single source of truth for muting: the settings menu, the button of a silent phone and the
	// keyboard shortcut all call this, so what is shown and what is said stay in sync.
	let showSoundUnlock: (needed: boolean) => void = () => {};
	// Audio is "blocked" until the AudioContext is actually running, which browsers refuse before
	// a DIRECT user interaction.
	const audioBlocked = () => soundManager.isSupported() && !soundManager.isUnlocked();
	const refreshSoundUnlock = () => showSoundUnlock(touch && audioBlocked() && !soundEvents.isMuted());
	/** Never mutes: any touch may have unlocked the audio by the time the button's click arrives. */
	function unlockSound(): void {
	// THIS click is the direct gesture browsers require: unlock synchronously and load
	// the sounds, without flipping the mute preference. The AudioContext state-change
	// listener takes the button away once it actually starts running.
	soundManager.unlock();
	void initSoundOnFirstInteraction();
	userInteractionDetected = true;
	deps.announce('game.sound_unmuted');
	refreshSoundUnlock();
	}
	function toggleSound(): void {
	// Still blocked, and the player hasn't muted on purpose: they are asking to hear it.
	if (audioBlocked() && !soundEvents.isMuted()) {
		unlockSound();
		return;
	}
	const muted = soundEvents.toggleMute();
	refreshSoundUnlock();
	// Speak the new state instantly (assertive) so the player gets immediate
	// feedback even mid-utterance.
	deps.announce(muted ? 'game.sound_muted' : 'game.sound_unmuted');
	}

	// sound (same logic)
	let soundEnabled = false;
	let soundInitialized = false;
	let userInteractionDetected = false;

	const initSoundOnFirstInteraction = async () => {
	if (soundInitialized) return;
	soundInitialized = true;
	try {
		if (!soundManager.isSupported()) {
		console.debug('[sound] initSound: Web Audio API not supported');
		return;
		}
		console.debug('[sound] initSound: loading finger sound…');
		const loaded = await soundManager.loadSound('finger', 'assets/sounds/finger.ogg');
		if (loaded) {
		soundEnabled = true;
		// The travelling-token hop: a package MAY ship a themed `token.hop` cue (a car "vroom",
		// a die tap…); when it doesn't, we fall back to the client's built-in navigation
		// "finger" earcon so the hop is never silent. Honour the game-sound mute toggle and the
		// chosen volume, softened a touch since a hop fires repeatedly across a multi-square move.
		playTokenHopSound = () => {
			// Which cue (or none) is decided in audioGating; overlap keeps each hop
			// fire-and-forget so consecutive taps don't cut each other off — otherwise a fast
			// multi-square move blurs into fewer audible hops.
			switch (tokenHopCue({
			loaded: soundEnabled,
			muted: soundEvents.isMuted(),
			hasPackageCue: soundEvents.hasEvent('token.hop'),
			})) {
			case 'package':
				soundEvents.playEventOverlap('token.hop', 0.5);
				break;
			case 'fallback':
				playSound('finger', { volume: soundEvents.getVolume() * 0.5, overlap: true }).catch(() => {});
				break;
			case 'silent':
				break;
			}
		};
		}
		console.debug('[sound] initSound: finger loaded =', loaded, '| AudioContext =', soundManager.getAudioContextState());
		// Preload the game-event earcon pack from the server (decoding needs an
		// AudioContext, which browsers only unlock after this first gesture).
		console.debug('[sound] initSound: preloading earcon pack…');
		// In a package game, preload that game's bundled sounds (its token is the pack id);
		// otherwise the default pack. Known once the game state has arrived.
		await soundEvents.preload(gameManager.getCurrentGameState()?.packageToken ?? undefined);
		console.debug('[sound] initSound: earcon pack preloaded | AudioContext =', soundManager.getAudioContextState());
	} catch (e) { console.debug('[sound] initSound: error initializing sound', e); }
	};

	// The very FIRST user gesture (anywhere on the page) unlocks the AudioContext and must
	// preload the earcon pack — otherwise a player who rolls the dice with Enter without ever
	// arrow-navigating a square would never hear any game sound (the buffers stay unloaded).
	let audioWasInBackground = false;
	const keepAudioAwake = (e: Event) => {
	if (userInteractionDetected) {
		const repair = audioRepair(soundManager.getAudioContextState(), touch, audioWasInBackground);
		audioWasInBackground = false;
		if (repair === 'renew') soundManager.renew();
		else if (repair === 'resume') soundManager.unlock();
		return;
	}
	userInteractionDetected = true;
	console.debug('[sound] first interaction detected via', e.type);
	// Resume the AudioContext SYNCHRONOUSLY inside the gesture so browsers actually
	// unlock it (a deferred resume() after an await can be ignored, which delayed sound).
	soundManager.unlock();
	void initSoundOnFirstInteraction();
	};
	// Browsers suspend a tab's AudioContext when it goes to the background. When a second
	// (in-private) window is open to simulate another player, only the focused tab keeps
	// audio "running" — the backgrounded one falls to "suspended" and its earcons go silent
	// until it regains focus, which looks like sound playing unpredictably in one window or
	// the other. Proactively resume the context whenever this page becomes visible/focused
	// again so earcons stay reliable across windows.
	const resumeAudioOnForeground = (reason: string) => {
	const state = soundManager.getAudioContextState();
	if (shouldResumeAudioContext(state)) {
		console.debug(`[sound] ${reason}: resuming AudioContext (was "${state}")`);
		soundManager.unlock();
	}
	};

	function attach(): void {
	// Cover the gesture types iPadOS/iOS Safari may deliver first: a tap can surface as
	// pointerdown / touchstart / touchend / click depending on context, and keyboard players
	// get keydown. Any one of them unlocks, and later ones repair what the background broke.
	// Captured, because menus and dialogs keep some of these events to themselves.
	AUDIO_UNLOCK_EVENTS.forEach(event =>
	document.addEventListener(event, keepAudioAwake, { capture: true, passive: true }));

	document.addEventListener('visibilitychange', () => {
	if (document.hidden) audioWasInBackground = true;
	else resumeAudioOnForeground('page visible');
	});
	window.addEventListener('focus', () => resumeAudioOnForeground('window focus'));
	}

	async function playSquareCue(square: { x: number; y: number }, gridSize: number): Promise<void> {
	if (!soundInitialized && userInteractionDetected) await initSoundOnFirstInteraction();
	if (soundEnabled) {
		const panValue = (square.x / (gridSize - 1)) * 2 - 1;
		const pitchValue = 1.8 - (square.y / (gridSize - 1)) * 0.8;
		playSound('finger', { volume: 0.3, pan: panValue, pitch: pitchValue }).catch(() => {});
	}
	}

	return {
		unlockSound,
		toggleSound,
		refreshSoundUnlock,
		showUnlockWith: show => { showSoundUnlock = show; },
		attach,
		playSquareCue,
		playTokenHop: () => playTokenHopSound(),
	};
}
