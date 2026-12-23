#!/bin/bash
# Session start for Claude Code on the web.
#
# A remote session gets a fresh container with the repository and Node, and nothing else this
# project needs: no .NET SDK, no PowerShell, no npm packages, no Playwright browser. Without them
# an agent can run exactly ONE of the four gates in AGENTS.md (the frontend suite) and has to
# write "could not run" in its summary instead of proving the change — which is the same as not
# having a gate at all.
#
# So this installs what the gates need, in the order verifying-changes runs them:
#   1. PowerShell            -> tools/tests/repository-language.tests.ps1 (and tools/*.ps1)
#   2. frontend npm packages -> npm run build && npm test
#   3. the .NET SDK          -> dotnet build / dotnet test
#   4. e2e npm packages
#   5. the matching browser  -> …without which the Playwright suite cannot start
#   6. the hidden packages   -> so the local-package half of AGENTS.md can be done and proven here
#   7. the chess engine      -> so the tests that talk to the real Stockfish run instead of skipping
#   8. the storage emulators -> so the tests against real Cosmos and Azurite run instead of skipping
#   9. a warm server build   -> so the first dotnet test is a test run, not a first build
#
# …and then points git at the repository's shared pre-push hook, which a fresh clone does not
# inherit: core.hooksPath is per-CLONE config, so the gate that refuses a red push was simply
# absent in every remote session until it was set here.
#
# The container is snapshotted once this finishes, so a later session starts with all of it
# already in place: the cost is paid per snapshot, not per session. Every step is idempotent — a
# second run finds the SDK installed, npm up to date and the browser present, and does nothing.
#
# Output is deliberately a handful of short lines. A session-start hook's stdout becomes context
# the agent carries for the rest of the conversation, and a full npm log is a poor use of it. The
# detail goes to $LOG, and the tail of it is printed if a step actually fails.
set -euo pipefail

# Local machines have their own .NET, their own PowerShell, their own node_modules and their own
# browsers, and this script has no business touching any of them. tools/dev.ps1 is the local path
# (see the README).
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
	exit 0
fi

ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
TMP="${TMPDIR:-/tmp}"
LOG="$TMP/corro-session-start.log"
DOTNET_DIR="${DOTNET_ROOT:-$HOME/.dotnet}"
PWSH_DIR="$HOME/.pwsh"
# The channel the server targets (server/CorroServer.csproj: net10.0). Moving the target
# framework means moving this line with it.
DOTNET_CHANNEL="10.0"
PWSH_VERSION="7.5.0"

: > "$LOG"

# Run a step quietly; on failure say which one it was, show the end of its log, and stop.
step() {
	local what="$1"; shift
	echo "[session-start] $what"
	if ! "$@" >> "$LOG" 2>&1; then
		echo "[session-start] FAILED: $what"
		tail -n 30 "$LOG"
		return 1
	fi
}

# ── 1. PowerShell, for the repository-conventions gate and the tools/ scripts ───────────────
install_pwsh() {
	mkdir -p "$PWSH_DIR"
	curl -sSL --retry 3 --max-time 180 -o "$TMP/pwsh.tar.gz" \
		"https://github.com/PowerShell/PowerShell/releases/download/v$PWSH_VERSION/powershell-$PWSH_VERSION-linux-x64.tar.gz"
	tar -xzf "$TMP/pwsh.tar.gz" -C "$PWSH_DIR"
	chmod +x "$PWSH_DIR/pwsh"
	rm -f "$TMP/pwsh.tar.gz"
}
[ -x "$PWSH_DIR/pwsh" ] || step "PowerShell $PWSH_VERSION" install_pwsh
export PATH="$PWSH_DIR:$PATH"

# ── 2. Frontend packages ────────────────────────────────────────────────────────────────────
# install, not ci: the container state is cached after this hook, and install is the one that
# takes advantage of what is already there.
step "frontend packages" npm install --prefix "$ROOT/frontend" --no-audit --no-fund

# ── 3. The .NET SDK ─────────────────────────────────────────────────────────────────────────
# Under $HOME rather than system-wide: no root needed, and it lands in the part of the container
# that is snapshotted.
install_dotnet() {
	curl -sSL --retry 3 --max-time 180 https://dot.net/v1/dotnet-install.sh -o "$TMP/dotnet-install.sh"
	bash "$TMP/dotnet-install.sh" --channel "$DOTNET_CHANNEL" --install-dir "$DOTNET_DIR" --no-path
	rm -f "$TMP/dotnet-install.sh"
}
[ -x "$DOTNET_DIR/dotnet" ] || step ".NET SDK $DOTNET_CHANNEL" install_dotnet

export DOTNET_ROOT="$DOTNET_DIR"
export PATH="$DOTNET_DIR:$PATH"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1

# The session's own shells need all of this, or `dotnet` and `pwsh` are simply not commands there.
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
	{
		echo "export DOTNET_ROOT=\"$DOTNET_DIR\""
		echo "export PATH=\"$DOTNET_DIR:$PWSH_DIR:\$PATH\""
		echo "export DOTNET_CLI_TELEMETRY_OPTOUT=1"
		echo "export DOTNET_NOLOGO=1"
	} >> "$CLAUDE_ENV_FILE"
fi

# ── 4-5. The E2E suite: its packages, and the browser it drives ─────────────────────────────
step "e2e packages" npm install --prefix "$ROOT/e2e" --no-audit --no-fund

# The image ships a Chromium build, but @playwright/test pins the revision it will launch and a
# newer package wants a newer one. Asking for it costs nothing when the pinned revision is already
# there, and the alternative — a suite that cannot start at all — is not one.
install_browser() { ( cd "$ROOT/e2e" && npx --yes playwright install chromium ); }
step "Playwright browser" install_browser

# ── 6. The hidden packages ──────────────────────────────────────────────────────────────────
# They live in a private repository, so a clean clone has none of them and the local-package
# rule in AGENTS.md could neither be followed nor checked from here. With HIDDEN_PACKAGES_TOKEN
# in the environment (a token that can read and push that repository), the clone lands next to
# the working tree and every package is linked under server/Packages/, where the tests, the
# validator and the server see it like a committed one. Edits are committed and pushed FROM
# that clone; CI tests a pull request with the private branch of the same name.
#
# The token is never written to disk: git asks the credential helper, which reads the variable
# when a fetch or push actually happens. Without the variable this step only says so — the
# packages are absent, and AGENTS.md asks the session to report that rather than green.
HIDDEN_CLONE="$HOME/corro-hidden-packages"
if [ -n "${HIDDEN_PACKAGES_TOKEN:-}" ]; then
	HIDDEN_REPOSITORY="${HIDDEN_PACKAGES_REPOSITORY:-}"
	if [ -z "$HIDDEN_REPOSITORY" ]; then
		origin_owner="$(git -C "$ROOT" remote get-url origin 2>/dev/null | sed -E 's#.*[:/]([^/]+)/[^/]+$#\1#')"
		HIDDEN_REPOSITORY="${origin_owner:-kastwey}/corro-hidden-packages"
	fi
	clone_hidden() {
		if [ ! -d "$HIDDEN_CLONE/.git" ]; then
			GIT_TERMINAL_PROMPT=0 git -c credential.helper='!f() { echo "username=x-access-token"; echo "password=${HIDDEN_PACKAGES_TOKEN}"; }; f' \
				clone --quiet "https://github.com/$HIDDEN_REPOSITORY.git" "$HIDDEN_CLONE"
			git -C "$HIDDEN_CLONE" config credential.helper '!f() { echo "username=x-access-token"; echo "password=${HIDDEN_PACKAGES_TOKEN}"; }; f'
		fi
		# Branch to branch: the private branch named like this session's engine branch, when one exists.
		branch="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
		if [ -n "$branch" ] && [ "$branch" != "HEAD" ] && git -C "$HIDDEN_CLONE" ls-remote --exit-code --heads origin "refs/heads/$branch" > /dev/null 2>&1; then
			git -C "$HIDDEN_CLONE" fetch --quiet origin "$branch" && git -C "$HIDDEN_CLONE" checkout --quiet "$branch"
		fi
	}
	step "hidden packages ($HIDDEN_REPOSITORY)" clone_hidden
	pwsh -NoProfile -File "$ROOT/tools/link-hidden-packages.ps1" -RepositoryRoot "$ROOT" -Source "$HIDDEN_CLONE" >> "$LOG" 2>&1 \
		|| echo "[session-start] hidden packages NOT linked; the local-package rule cannot be checked here (see $LOG)"
	if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
		echo "export CORRO_HIDDEN_PACKAGES=\"$HIDDEN_CLONE\"" >> "$CLAUDE_ENV_FILE"
	fi
	echo "[session-start] hidden packages linked from $HIDDEN_CLONE ($(git -C "$HIDDEN_CLONE" rev-parse --abbrev-ref HEAD)); commit and push them from there."
else
	echo "[session-start] HIDDEN_PACKAGES_TOKEN is not set: the hidden packages are absent, say so if the change touches a package family."
fi

# ── 7. The chess engine ─────────────────────────────────────────────────────────────────────
# The pinned Stockfish release, into .stockfish/ (gitignored). Never fatal, and bounded: without
# it only the chess bots are missing and the tests against the real engine skip themselves.
echo "[session-start] chess engine"
timeout 300 pwsh -NoProfile -File "$ROOT/tools/install-stockfish.ps1" >> "$LOG" 2>&1 \
	|| echo "[session-start] chess engine NOT installed; the real Stockfish tests will skip, so say so if the change touches chess bots (see $LOG)"

# ── 8. The storage emulators ────────────────────────────────────────────────────────────────
# Cosmos and Azurite in Docker, started by the script tools/dev.ps1 uses. The images are kept with
# the container, but the processes are not, so this runs in every session. The daemon is started
# directly: there is no systemd here and the init script cannot raise its limits. Never fatal, and
# bounded: without them only the integration tests that need them skip themselves.
start_emulators() {
	if ! docker info > /dev/null 2>&1; then
		setsid dockerd > "$TMP/corro-dockerd.log" 2>&1 < /dev/null &
		for _ in $(seq 30); do
			docker info > /dev/null 2>&1 && break
			sleep 1
		done
	fi
	timeout 240 pwsh -NoProfile -File "$ROOT/tools/start-emulators.ps1"
}
echo "[session-start] storage emulators"
start_emulators >> "$LOG" 2>&1 \
	|| echo "[session-start] storage emulators NOT running; the Cosmos and Azurite tests will skip, so say so if the change touches persistence (see $LOG)"

# ── 9. Warm the .NET build ──────────────────────────────────────────────────────────────────
# Restores the NuGet packages and compiles the server once. Never fatal: a warm-up is a
# convenience, and failing the whole start-up over one would throw away everything above.
echo "[session-start] warming the server build"
dotnet build "$ROOT/server/CorroServer.csproj" -p:SkipFrontendBuild=true --nologo >> "$LOG" 2>&1 \
	|| echo "[session-start] server warm-up skipped; it will build on first use (see $LOG)"

# ── And the shared pre-push hook ────────────────────────────────────────────────────────────
# core.hooksPath is per-CLONE git config, so a fresh container never inherits it and
# .githooks/pre-push — which refuses a push while the suites are red — was quietly doing nothing
# in every remote session. This is the worst place to lose that net: nobody is watching the
# terminal here to notice. AGENTS.md already asks every path that is not tools/dev.ps1 to enable
# it once per clone; a remote session is one of those paths, and this is where it does it.
#
# It leaves the working tree alone: .githooks/pre-push is already mode 100755 in the index, so
# the installer's chmod and update-index find nothing to change and stage nothing. Idempotent,
# and deliberately NOT fatal — the hook is a local safety net (CI is the real gate), so a failure
# here must not throw away the SDK, the packages and the browser installed above.
echo "[session-start] pre-push hook"
pwsh -NoProfile -File "$ROOT/tools/install-hooks.ps1" -RepositoryRoot "$ROOT" >> "$LOG" 2>&1 \
	|| echo "[session-start] pre-push hook NOT installed; a push will not run the suites (see $LOG)"

echo "[session-start] ready — dotnet $(dotnet --version), pwsh $PWSH_VERSION, node $(node --version)."
echo "[session-start] All four gates in AGENTS.md can be run; E2E from e2e/, never the repo root."
echo "[session-start] git push runs the frontend + backend suites and blocks a red push; RUN_E2E=1 adds E2E."
