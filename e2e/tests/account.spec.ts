// account.spec.ts — the optional player account control in the lobby.
//
// The server registers a stand-in sign-in provider ONLY under ASPNETCORE_ENVIRONMENT=E2E. It
// replaces the trip to a real provider's consent screen and nothing else: the route, the account
// resolution and the session cookie are all the production ones, so every state the audit sees here
// is the state a real player gets.
//
// The states covered are the ones the accessibility gate needs: signed out, signed in, and the
// failed sign-in notice. The shared fixture runs Axe after each settled mutation.

import { test, expect } from '../helpers/test';
import { flushAxeAudit } from '../helpers/axeAudit';
import {
	appI18n, closeAccountSettings, createGame, gotoLobbyHome, joinGame, newPlayerPage, openJoinForm,
	openAccountSettings, signOutFromMenu, switchTheme,
} from '../helpers/game';

const es = appI18n('es').account as Record<string, string> & { provider: Record<string, string> };

/** The sign-in affordance for the E2E stand-in, as a player sees it. */
function signInLinkName(): string {
	return es.signInWith.replace('{{provider}}', es.provider.e2e);
}

test('signed out, the lobby offers a sign-in link that navigates rather than a button', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await gotoLobbyHome(page);

	const bar = page.locator('#account-bar');
	await expect(bar).toBeVisible();
	await expect(bar).toContainText(es.signInPrompt);

	// A LINK, not a button: it leaves the page, and announcing "button" would misdescribe that.
	const link = page.getByRole('link', { name: signInLinkName() });
	await expect(link).toBeVisible();
	await expect(link).toHaveAttribute('href', /\/api\/auth\/signin\/e2e\?returnUrl=/);
	await expect(page.getByRole('button', { name: signInLinkName() })).toHaveCount(0);

	// One way in per provider is a LIST: named, and counted — "list, 1 item" is worth hearing before
	// you start through them, which a bare group could name but never count. Still no landmark: the
	// lobby's landmark tree stays flat.
	const ways = page.getByRole('list', { name: /.+/ }).filter({ has: page.locator('.account-signin-link') });
	await expect(ways.getByRole('listitem')).toHaveCount(1); // the E2E stand-in is the only provider
	await expect(page.locator('#account-bar section, #account-bar [role="region"]')).toHaveCount(0);
});

test('signing in says so and offers signing out again', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await gotoLobbyHome(page);

	await page.getByRole('link', { name: signInLinkName() }).click();

	// Back on the lobby, now with a session. The status is one flowing sentence — and it names
	// nobody, because nothing is taken from the provider's profile: an account has no name until
	// its owner chooses a username.
	const status = page.locator('#account-bar .account-status');
	await expect(status).toHaveText(es.signedIn);
	await expect(page.getByRole('link', { name: signInLinkName() })).toHaveCount(0);

	// Signing in must not have disturbed the lobby itself.
	await expect(page.locator('#go-create-btn')).toBeVisible();

	// Signing out lives in the account menu now: one control named with the player, rather than
	// two buttons in the header that everybody passes on the way to everything else.
	await signOutFromMenu(page);

	await expect(page.locator('#account-bar .account-status')).toHaveCount(0);
	await expect(page.getByRole('link', { name: signInLinkName() })).toBeVisible();
});

test('a session survives a reload', async ({ browser }) => {
	// The whole point of the server-issued cookie: the player stays signed in without the client
	// holding anything itself.
	const page = await newPlayerPage(browser);
	await gotoLobbyHome(page);
	await page.getByRole('link', { name: signInLinkName() }).click();
	await expect(page.locator('#account-bar .account-status')).toBeVisible();

	await gotoLobbyHome(page);

	await expect(page.locator('#account-bar .account-status'))
		.toHaveText(es.signedIn);
});

test('two players signing in separately get their own accounts', async ({ browser }) => {
	// Separate contexts are separate browsers, so each holds its own session cookie.
	const ana = await newPlayerPage(browser);
	const berto = await newPlayerPage(browser);

	await ana.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=ana');
	await berto.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=berto');

	// Told apart by the login each one holds, which the settings spell out.
	for (const [page, subject] of [[ana, 'ana'], [berto, 'berto']] as const) {
		await expect(page.locator('#account-bar .account-status')).toHaveText(es.signedIn);
		await openAccountSettings(page);
		await expect(page.locator('.account-method-line').first())
			.toContainText(`${subject}@e2e.invalid`);
	}
});

test('a failed sign-in is announced and says playing without an account still works', async ({ browser }) => {
	// The server sends an incomplete sign-in back here rather than to an error page, because the
	// player can still do everything that matters without an account.
	const page = await newPlayerPage(browser);
	await page.goto('/?signInError=1');

	const alert = page.locator('#account-bar .account-error');
	await expect(alert).toBeVisible();
	await expect(alert).toHaveAttribute('role', 'alert');
	await expect(alert).toHaveText(es.signInFailed);

	// Retrying stays available beside the explanation.
	await expect(page.getByRole('link', { name: signInLinkName() })).toBeVisible();

	// Audit this state before the marker is gone from the URL and a reload could drop it.
	await flushAxeAudit(page);

	// The marker is consumed so a later reload cannot replay a stale failure.
	await expect(page).toHaveURL(/\/$|\/\?$/);
	await page.reload();
	await expect(page.locator('#account-bar .account-error')).toHaveCount(0);
});

// ── the account settings dialog ──────────────────────────────────────────────

const settings = appI18n('es').account.settings as Record<string, string>;

/** Signs in and opens the account settings, the starting point for the tests below. */
async function openSettings(page: import('../helpers/test').Page, subject = 'e2e-player') {
	await page.goto(`/api/auth/signin/e2e?returnUrl=%2F&subject=${subject}`);
	await expect(page.locator('#account-bar .account-status')).toBeVisible();
	await openAccountSettings(page);
	// The dialog places its own initial focus shortly after opening. Wait for that to settle, so a
	// test that moves focus is not racing it — and so the intended landing spot stays pinned.
	// A SCREEN lands on its heading, which is the top of what you just opened. The dialog it
	// replaced landed on the first field, because a dialog has no top to speak of.
	await expect(page.locator('#settings-heading')).toBeFocused();
}

/**
 * Starts a link exactly as the settings form does — a same-site form POST — naming the subject the
 * E2E stand-in should answer with, which stands in for somebody consenting at a real provider.
 * The form holds hidden fields only and the page leaves at once, so nothing is ever shown.
 */
async function linkAs(page: import('../helpers/test').Page, subject: string) {
	await Promise.all([
		page.waitForURL(url => !url.pathname.startsWith('/api/')),
		page.evaluate(stand => {
			const form = document.createElement('form');
			form.method = 'post';
			form.action = '/api/auth/link/e2e';
			form.hidden = true;
			for (const [name, value] of Object.entries({ returnUrl: '/', subject: stand })) {
				const field = document.createElement('input');
				field.type = 'hidden';
				field.name = name;
				field.value = value;
				form.appendChild(field);
			}
			document.querySelector('main')!.appendChild(form);
			form.submit();
		}, subject),
	]);
}

/** Leaving the settings screen, which is a back button now rather than a dialog's Close. */
const closeSettings = closeAccountSettings;

test('the settings show the account, its sign-in methods and how to erase it', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await openSettings(page);

	// ONE name to fill in, the username. It starts empty — nothing is imported from the provider —
	// and is capped at what the server accepts, which is also what a seat's name allows.
	const fields = page.locator('.account-settings input[type="text"]');
	await expect(fields).toHaveCount(1);
	const name = page.locator('#account-handle-input');
	await expect(name).toHaveValue('');
	await expect(name).toHaveAttribute('maxlength', '20');
	await expect(page.locator('label[for="account-handle-input"]')).toHaveText(settings.handleLabel);

	// The one linked method reads as a single sentence.
	await expect(page.locator('.account-method-line').first())
		.toHaveText(settings.methodLinkedTo
			.replace('{{provider}}', appI18n('es').account.provider.e2e)
			.replace('{{email}}', 'e2e-player@e2e.invalid'));

	await expect(page.locator('#account-delete-btn')).toBeVisible();
});

test('the only sign-in method is refused with a spoken reason, never a disabled attribute', async ({ browser }) => {
	// The project rule: a control that will not act stays focusable and says why, so a
	// screen-reader user can reach it and understand instead of meeting a dead control.
	const page = await newPlayerPage(browser);
	await openSettings(page);

	const unlink = page.locator('button.account-unlink-btn').first();
	await expect(unlink).toHaveAttribute('aria-disabled', 'true');
	await expect(unlink).not.toHaveAttribute('disabled', /.*/);

	// It is genuinely reachable by keyboard: in the tab order and able to hold focus. Playwright's
	// own focus()/click() refuse to drive an aria-disabled control, which is itself confirmation
	// that the state is exposed properly — so focus it the way the browser would.
	expect(await unlink.evaluate((element: HTMLElement) => element.tabIndex)).toBe(0);
	await unlink.evaluate((element: HTMLElement) => element.focus());
	await expect(unlink).toBeFocused();

	const hintId = await unlink.getAttribute('aria-describedby');
	await expect(page.locator(`#${hintId}`)).toHaveText(settings.lastMethodHint);

	// Activating it explains itself rather than doing nothing. Driven from the keyboard because
	// that is the path this control exists for — and because Playwright refuses to click an
	// aria-disabled element, which is itself confirmation that the state is exposed correctly.
	await page.keyboard.press('Enter');
	await expect(page.locator('.account-settings-status')).toHaveText(settings.lastMethodHint);
});

test('choosing a username updates what the lobby says about you', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await openSettings(page, 'username-chooser');

	await page.locator('#account-handle-input').fill('AnaLaRoja');
	await page.locator('#account-handle-save').click();

	await expect(page.locator('.account-settings-status')).toHaveText(settings.handleSaved);

	// The account bar reflects it as soon as the screen is left.
	await closeSettings(page);
	await expect(page.locator('#account-bar .account-status'))
		.toHaveText((appI18n('es').account.signedInAs as string).replace('{{name}}', 'AnaLaRoja'));

	// And it survives the next sign-in: the provider has no say in what somebody is called.
	await page.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=username-chooser');
	await expect(page.locator('#account-bar .account-status'))
		.toHaveText((appI18n('es').account.signedInAs as string).replace('{{name}}', 'AnaLaRoja'));
});

test('erasing asks first, defaults to keeping the account, and then really erases it', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await openSettings(page, 'to-be-erased');

	await page.locator('#account-delete-btn').click();

	// Irreversible, so the safe answer holds focus.
	const cancel = page.locator('#account-delete-cancel');
	await expect(cancel).toBeFocused();
	await expect(page.locator('#account-delete-confirm')).toBeVisible();
	// Audit the confirmation state before it is dismissed.
	await flushAxeAudit(page);

	// Backing out restores the original control.
	await cancel.click();
	await expect(page.locator('#account-delete-confirm')).toHaveCount(0);
	await expect(page.locator('#account-delete-btn')).toBeFocused();

	await page.locator('#account-delete-btn').click();
	await page.locator('#account-delete-confirm').click();

	// The dialog closes and the lobby is back to its signed-out state.
	await expect(page.locator('.account-settings')).not.toBeVisible();
	await expect(page.locator('#account-bar .account-status')).toHaveCount(0);
	await expect(page.getByRole('link', { name: signInLinkName() })).toBeVisible();

	// Erasure is real: signing in with the same login starts a genuinely new account.
	await page.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=to-be-erased');
	await expect(page.locator('#account-bar .account-status'))
		.toHaveText(appI18n('es').account.signedIn as string);
});

test('the settings and every refusal state are Axe-clean in the dark theme too', async ({ browser }) => {
	// Axe only ever audits the theme actually rendered, so the dark palette needs its own pass —
	// the refused control in particular, whose state must not be carried by dimming alone.
	const page = await newPlayerPage(browser);
	await page.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=dark-theme');
	await expect(page.locator('#account-bar .account-status')).toBeVisible();

	await switchTheme(page);
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	await openAccountSettings(page);
	// A SCREEN lands on its heading, which is the top of what you just opened. The dialog it
	// replaced landed on the first field, because a dialog has no top to speak of.
	await expect(page.locator('#settings-heading')).toBeFocused();

	// The refused control keeps a readable foreground in this palette, not just a faded one.
	await expect(page.locator('button.account-unlink-btn').first()).toHaveAttribute('aria-disabled', 'true');
	await flushAxeAudit(page);

	// The erase confirmation is its own colour scheme; audit it before it is dismissed.
	await page.locator('#account-delete-btn').click();
	await expect(page.locator('#account-delete-confirm')).toBeVisible();
	await flushAxeAudit(page);
	await page.locator('#account-delete-cancel').click();

	// And a status message, which lands on the dialog's own surface.
	await page.locator('#account-handle-input').fill('ana oscura');
	await page.locator('#account-handle-save').click();
	await expect(page.locator('.account-settings-status')).toHaveText(settings.handleBadCharacters);
	await flushAxeAudit(page);
	await page.locator('#account-handle-input').fill('AnaOscura');
	await page.locator('#account-handle-save').click();
	await expect(page.locator('.account-settings-status')).toHaveText(settings.handleSaved);
	await flushAxeAudit(page);
});

test('a login another account owns cannot be linked away from it', async ({ browser }) => {
	// The takeover the whole design prevents, approached from the linking side.
	const berto = await newPlayerPage(browser);
	await berto.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=berto');
	await expect(berto.locator('#account-bar .account-status')).toBeVisible();

	const ana = await newPlayerPage(browser);
	await openSettings(ana, 'ana');

	// Ana tries to add the login Berto already holds. The E2E provider takes the subject
	// directly, standing in for Berto consenting at a real provider's screen.
	await linkAs(ana, 'berto');

	// She lands back on the lobby with the settings reopened, explaining the refusal.
	await expect(ana.locator('.account-settings')).toBeVisible();
	await expect(ana.locator('.account-settings-status')).toHaveText(
		settings.linkClaimed.replace('{{provider}}', appI18n('es').account.provider.e2e));

	// Berto still holds his own account.
	await gotoLobbyHome(berto);
	await expect(berto.locator('#account-bar .account-status'))
		.toHaveText(appI18n('es').account.signedIn as string);
});

test('the link markers are consumed so a reload cannot replay a stale outcome', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await openSettings(page, 'marker-test');
	await linkAs(page, 'marker-test');

	await expect(page.locator('.account-settings-status')).toHaveText(
		settings.linkAlready.replace('{{provider}}', appI18n('es').account.provider.e2e));
	await expect(page).toHaveURL(/\/$|\/\?$/);

	await gotoLobbyHome(page);
	await expect(page.locator('.account-settings')).toHaveCount(0);
});

test('a link cannot be started by following an address', async ({ browser }) => {
	// The session cookie is SameSite=Lax, so it travels on a top-level GET from any other site.
	// Adding a sign-in method is therefore a POST and nothing else: a page that points a signed-in
	// player at this address gets an error, and the account gets nothing.
	const page = await newPlayerPage(browser);
	await openSettings(page, 'no-get-link');
	await flushAxeAudit(page);

	// Whatever the server answers a GET with, it is not the link route: nothing is redirected
	// back with an outcome, because nothing was attempted.
	const response = await page.request.get('/api/auth/link/e2e?returnUrl=%2F&subject=intruder');
	expect(response.url()).not.toContain('linkResult');

	// The intruder's login opens an account of its own, not this one.
	const intruder = await newPlayerPage(browser);
	await intruder.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=intruder');
	await expect(intruder.locator('#account-bar .account-status')).toBeVisible();
	const mine = await (await page.request.get('/api/auth/me')).json();
	const theirs = await (await intruder.request.get('/api/auth/me')).json();
	expect(mine.user.identities).toHaveLength(1);
	expect(theirs.user.userId).not.toBe(mine.user.userId);
});

test('an outcome written into the address is never repeated back', async ({ browser }) => {
	// Anybody can write a link to this site. Whatever it claims, the page says only its own words.
	const page = await newPlayerPage(browser);
	await openSettings(page, 'forged-outcome');
	const forged = 'Your account is locked, call 555 0100';

	await page.goto(`/?linkResult=${encodeURIComponent(forged)}&linkProvider=${encodeURIComponent(forged)}`);

	await expect(page.locator('.account-settings-status')).toHaveText(
		settings.linkFailed.replace('{{provider}}', settings.linkUnknownProvider));
	await expect(page.locator('body')).not.toContainText('555 0100');
	await flushAxeAudit(page);

	// A made-up "your accounts were joined" names no service we know, so it says nothing at all.
	await page.goto(`/?merged=1&linkProvider=${encodeURIComponent(forged)}&mergedTables=7`);
	await expect(page.locator('#account-bar .account-status')).toBeVisible();
	await expect(page.locator('dialog[open]')).toHaveCount(0);
	await expect(page.locator('body')).not.toContainText('555 0100');
});

test('signing out everywhere ends the session on every device', async ({ browser }) => {
	const laptop = await newPlayerPage(browser);
	const phone = await newPlayerPage(browser);
	await phone.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=two-devices');
	await expect(phone.locator('#account-bar .account-status')).toBeVisible();
	await openSettings(laptop, 'two-devices');

	// The control says what it does before it does it.
	const everywhere = laptop.locator('#account-signout-everywhere-btn');
	await expect(everywhere).toHaveText(settings.signOutEverywhere);
	await expect(everywhere).toHaveAccessibleDescription(settings.sessionsExplanation);
	await flushAxeAudit(laptop);
	await everywhere.click();

	// This browser is signed out…
	await expect(laptop.getByRole('link', { name: signInLinkName() })).toBeVisible();
	// …and so is the other one, whose cookie nobody touched: the server no longer honours it.
	expect((await (await phone.request.get('/api/auth/me')).json()).signedIn).toBe(false);
	await phone.reload();
	await expect(phone.getByRole('link', { name: signInLinkName() })).toBeVisible();
	await flushAxeAudit(phone);
});

test('signing out makes a copy of that session useless, and leaves other devices alone', async ({ browser }) => {
	const laptop = await newPlayerPage(browser);
	const phone = await newPlayerPage(browser);
	await phone.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=copied-cookie');
	await expect(phone.locator('#account-bar .account-status')).toBeVisible();
	await laptop.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=copied-cookie');
	await expect(laptop.locator('#account-bar .account-status')).toBeVisible();

	// Somebody copies the laptop's session cookie before its owner signs out.
	const copied = (await laptop.context().cookies()).filter(cookie => cookie.name === 'corro.session');
	expect(copied).toHaveLength(1);
	await signOutFromMenu(laptop);
	await expect(laptop.getByRole('link', { name: signInLinkName() })).toBeVisible();

	const thief = await newPlayerPage(browser);
	await thief.context().addCookies(copied);
	expect((await (await thief.request.get('/api/auth/me')).json()).signedIn).toBe(false);
	expect((await (await phone.request.get('/api/auth/me')).json()).signedIn).toBe(true);
});

test('creating a game still works without signing in', async ({ browser }) => {
	// The rule the whole feature rests on: accounts are additive and never a precondition.
	const page = await newPlayerPage(browser);
	await gotoLobbyHome(page);

	await expect(page.locator('#account-bar .account-status')).toHaveCount(0);
	await page.locator('#go-create-btn').click();

	await expect(page.locator('#create-form')).toBeVisible();
	await expect(page.locator('#host-name')).toBeEditable();
});

// An account has ONE name, its username, and the table uses it. There used to be two — a "name
// other players see" imported from the provider and a "public name" — and the table sat a signed-in
// player under the first, usually a real name, while everything else addressed them by the second.
test('a player with a username is seated under it, and is not asked for a name', async ({ browser }) => {
	const lobby = appI18n('es').lobby as Record<string, string>;
	const page = await newPlayerPage(browser);
	await openSettings(page, 'seat-by-username');
	await page.locator('#account-handle-input').fill('SeatAna');
	await page.locator('#account-handle-save').click();
	await expect(page.locator('.account-settings-status')).toHaveText(settings.handleSaved);
	await closeSettings(page);

	await gotoLobbyHome(page);
	await page.locator('#go-create-btn').click();

	// The form says which name will be used instead of asking for one, right where the field was.
	const notice = page.locator('#host-name-known');
	await expect(notice).toHaveText(lobby.playingAs.replace('{{name}}', 'SeatAna'));
	await expect(page.locator('#host-name-group')).toBeHidden();
	expect(await notice.evaluate(
		element => element.previousElementSibling?.id)).toBe('host-name-group');
	await flushAxeAudit(page);

	// The seat carries the username and nothing beside it: one name, said once.
	await createGame(page, 'ignored', 'snakes-and-ladders');
	const seat = page.locator('#table-players .player-item').first();
	await expect(seat).toHaveAttribute('aria-label', /^SeatAna, /);
	expect(((await seat.getAttribute('aria-label')) ?? '').match(/seatana/gi)).toHaveLength(1);
	expect(((await seat.textContent()) ?? '').match(/seatana/gi)).toHaveLength(1);
	await flushAxeAudit(page);
});

test('signed in without a username, a table asks for a name like it asks anybody', async ({ browser }) => {
	// Signing in must never make sitting down harder, and it must not seat somebody under a name
	// they did not choose: nothing is taken from the provider's profile.
	const page = await newPlayerPage(browser);
	await page.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=seat-without-username');
	await expect(page.locator('#account-bar .account-status')).toBeVisible();

	await gotoLobbyHome(page);
	await page.locator('#go-create-btn').click();
	await expect(page.locator('#host-name')).toBeEditable();
	await expect(page.locator('#host-name-known')).toBeHidden();

	await createGame(page, 'Núria', 'snakes-and-ladders');
	await expect(page.locator('#table-players .player-item').first())
		.toHaveAttribute('aria-label', /^Núria, /);
});

test('nobody can sit at a table under somebody else\'s username', async ({ browser }) => {
	// The table shows one name per seat, so a guest seated as "SeatOwner" would simply BE that
	// player to everybody listening.
	const owner = await newPlayerPage(browser);
	await openSettings(owner, 'seat-owner');
	await owner.locator('#account-handle-input').fill('SeatOwner');
	await owner.locator('#account-handle-save').click();
	await expect(owner.locator('.account-settings-status')).toHaveText(settings.handleSaved);
	await closeSettings(owner);
	const code = await createGame(owner, 'ignored', 'snakes-and-ladders');

	const guest = await newPlayerPage(browser);
	await openJoinForm(guest, code, 'seatowner');
	await guest.locator('#join-token-list input.token-radio:not([data-taken])').first().dispatchEvent('click');
	await guest.locator('#join-final-button').click();

	// Refused with the reason, and the name is still in the form to fix.
	await expect(guest.locator('#error-message'))
		.toHaveText((appI18n('es').serverErrors as Record<string, string>).PLAYER_NAME_TAKEN);
	await expect(guest.locator('#player-name-step2')).toHaveValue('seatowner');
	await expect(owner.locator('#table-players .player-item')).toHaveCount(1);
	await flushAxeAudit(guest);
});

// Reported from a real session: signed in, delete a table from the lobby, confirm — and the table
// is still there. The signed-out path was covered (lobby-accessibility) and works; being signed in
// adds a second source for that list, the seats the ACCOUNT holds, and this is the only test that
// deletes a table with both sources answering.
test('a signed-in host deletes a table and it is gone, in the list and after a reload', async ({ browser }) => {
	const page = await newPlayerPage(browser);
	await page.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=delete-my-table');
	await expect(page.locator('#account-bar .account-status')).toBeVisible();

	await createGame(page, 'ignored', 'snakes-and-ladders');
	await expect(page.locator('#table-view')).toBeVisible();
	await page.locator('#table-back').click();
	await expect(page.locator('#view-home')).toBeVisible();

	const saved = page.locator('#your-games-list .saved-game-item');
	await expect(saved).toHaveCount(1);
	await saved.locator('.saved-game-delete').dispatchEvent('click');
	const confirm = page.locator('.game-dialog.dialog-confirm');
	await expect(confirm).toBeVisible();
	await confirm.locator('.btn-primary').click();

	// Gone from the list this browser is looking at…
	await expect(page.locator('#your-games-empty')).toBeVisible();
	await expect(saved).toHaveCount(0);
	// …and gone from the account, which is the half that only a signed-in player has.
	await gotoLobbyHome(page);
	await expect(page.locator('#your-games-empty')).toBeVisible();
	await expect(saved).toHaveCount(0);
});

// The cross-device half of the same story, and the one actually reported: the table is in the list
// because the ACCOUNT holds a seat at it, not because this browser stored one. The row offers
// Delete — the seat says it is the host — and there is no stored secret behind it.
test('a signed-in host deletes a table this browser has never stored', async ({ browser }) => {
	const first = await newPlayerPage(browser);
	await first.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=delete-from-elsewhere');
	await expect(first.locator('#account-bar .account-status')).toBeVisible();
	await createGame(first, 'ignored', 'snakes-and-ladders');
	await expect(first.locator('#table-view')).toBeVisible();

	// A second browser: same person, same account, nothing in its storage.
	const other = await newPlayerPage(browser);
	await other.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=delete-from-elsewhere');
	await expect(other.locator('#account-bar .account-status')).toBeVisible();
	await gotoLobbyHome(other);

	const saved = other.locator('#your-games-list .saved-game-item');
	await expect(saved).toHaveCount(1);
	await saved.locator('.saved-game-delete').dispatchEvent('click');
	const confirm = other.locator('.game-dialog.dialog-confirm');
	await expect(confirm).toBeVisible();
	await confirm.locator('.btn-primary').click();

	await expect(other.locator('#your-games-empty')).toBeVisible();
	await gotoLobbyHome(other);
	await expect(other.locator('#your-games-empty')).toBeVisible();
});

// The row a guest gets, at a table this browser never stored. It used to say "remove from list"
// and only cleared this browser's storage — nothing at all here, so the row came straight back.
// It leaves the table now, which is the same thing from every device.
test('a signed-in guest leaves a table this browser has never stored', async ({ browser }) => {
	const host = await newPlayerPage(browser);
	const code = await createGame(host, 'Ana', 'snakes-and-ladders');

	const guest = await newPlayerPage(browser);
	await guest.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=leave-from-elsewhere');
	await expect(guest.locator('#account-bar .account-status')).toBeVisible();
	await joinGame(guest, code, 'Berto');
	const seatName = /Berto/;
	await expect(host.locator('#table-players')).toContainText(seatName);

	// A second browser: same person, same account, nothing in its storage.
	const other = await newPlayerPage(browser);
	await other.goto('/api/auth/signin/e2e?returnUrl=%2F&subject=leave-from-elsewhere');
	await expect(other.locator('#account-bar .account-status')).toBeVisible();
	await gotoLobbyHome(other);

	const saved = other.locator('#your-games-list .saved-game-item');
	await expect(saved).toHaveCount(1);
	await saved.locator('.saved-game-leave').dispatchEvent('click');
	await other.locator('.game-dialog.dialog-confirm .btn-primary').click();

	await expect(other.locator('#your-games-empty')).toBeVisible();
	// Not a row hidden on one device: the seat is really given up, and the table says so.
	await expect(host.locator('#table-players')).not.toContainText(seatName);
	// …and it stays gone, which is what "remove from list" could never manage here.
	await gotoLobbyHome(other);
	await expect(other.locator('#your-games-empty')).toBeVisible();
});
