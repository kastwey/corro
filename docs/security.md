# Security

What the server assumes about who is calling it, and where each assumption is enforced. Nothing
here replaces the rule the whole design rests on — the server is authoritative, and a client is
never believed about the game — it covers the part that rule does not: who may act for whom,
how much, and from where.

Everything below has a regression test. They are named after what they keep true, not after the
incident that produced them: `HubAuthorizationTests`, `SecurityPipelineTests`,
`GameControllerReadTests`, `GameStateFlushOnShutdownTests`, `UnlockCodeLeakTests`, and the
package, account and client suites the sections point at.

## Who may act for a seat

A connection becomes a player by proving a seat: its secret (`JoinGameWithAuth`,
`ReconnectLobby`), the account the seat belongs to, or a re-entry code. Until then it is nobody.

- **A public id is never a credential.** Player ids and the host id are sent to everybody at a
  table. A hub method that changes a table asks the *connection* who it is
  (`GameHub.CallerIsHostAsync`, `IsConnectionAuthenticated`) and never the request. The five
  host actions that only compared `request.HostId` are why this section exists.
- **There is no way into a match's group without a seat.** The group carries the chat and the
  state. A test refuses any public hub method shaped like `Join…(string id)`.
- **Leaving ends it.** A connection that gives up its seat is removed from the table's groups and
  stops counting as seated there.

## What a stranger can learn about a table

A table is joined by its id, so the id is a capability: twelve characters of 36 (about 4.7e18).
Invite codes stay six characters because people read them aloud; they are protected by the limit
on looking one up.

- `GET /api/game/{id}` says that the table exists and what stage it is at. Nothing else.
- `GameDocument.Sanitized()` is the only form of a document a client ever receives: no
  credentials, no account ids, no chat (that arrives once, through `ChatHistory`, to a seat
  that proved itself), no storage keys.
- `GetGamesInfo` describes at most 60 ids per call and ignores anything that could not be one.

## Limits

`RateLimiter` holds token buckets keyed by connection or by client address
(`RateLimitOptions`, configuration section `RateLimits`). One instance serves the hub
(`HubRateLimitFilter`, a hub filter, so a new method is limited without anybody remembering to)
and the REST API (`SecurityPipeline`).

| Allowance | Keyed by | Default |
| --- | --- | --- |
| Every hub call | connection | 120 at once, 1200 a minute |
| Chat and direct messages | connection | 10 at once, 40 a minute |
| Looking up a table or seat by a code or id | address | 30 at once, 30 a minute |
| New tables | address | 15 at once, 6 a minute |
| Open hub connections | address | 60 |
| REST API | address | 120 at once, 240 a minute |
| Package uploads and stagings | address | 12 at once, 6 a minute |

An IPv6 address is reduced to its /64. A refused call answers `RATE_LIMITED` (a `HubException`
for a method that returns something, the `Error` event otherwise, HTTP 429 on the API).

The limits are off in the E2E environment, which drives hundreds of tables from one address.
They are proven by unit tests over a fake clock instead.

**The client address is only as good as the proxy configuration.** Behind App Service every
request arrives from the platform's front end. `SecurityPipeline.UseCorroSecurity` trusts the
last hop of `X-Forwarded-For`/`X-Forwarded-Proto` when `WEBSITE_SITE_NAME` is set (App Service
sets it) or `ForwardedHeaders:Enabled` is true. Run the server behind any other proxy without
that setting and every player shares one allowance.

## The browser side

- **Content-Security-Policy** (`ContentSecurityPolicy.Build`): scripts from this origin only, no
  inline script, no `eval`. Every page and every script is self-hosted, so there is nothing to
  allow-list; the voice server is the one other host the page connects to and is added from
  configuration. Do not add `'unsafe-inline'` or `'unsafe-eval'` to make something work — a test
  refuses both. Move the script to a file.
- **Other headers** on every response, static files included: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY` (and `frame-ancestors 'none'`), `Referrer-Policy: same-origin` (a
  table's id is in the board's address), a `Permissions-Policy` that leaves only the microphone,
  and HSTS outside development.
- **Same origin for anything that changes state.** The session cookie is `SameSite=Lax`, which
  stops other *sites* but not other origins of the same site: a sibling subdomain could post to
  the account endpoints or open the hub with the player's cookie. A request under `/api` that is
  not a read, and any request to `/gamehub`, is refused when its `Origin` is not this origin.
- **Text is text.** Nothing a player or a package author typed is assigned to `innerHTML`
  unescaped; a source-scan test in `frontend/test` refuses a new interpolated sink. A package's
  translations cannot stand in for the engine's own strings.

## Packages are untrusted input

An uploaded `.corro` is parsed by the server and rendered by every client at the table, and
uploading one needs no account. The loader treats every string in it as hostile: names that
become paths are validated against a grammar and contained in the package folder, numbers are
capped (`PackageLimits`), SVG goes through an allow-list sanitiser whose patterns are linear,
and a staging that no table uses expires. See [`CORRO_FORMAT.md`](../CORRO_FORMAT.md) for the
limits an author sees.

An unlock code is a shared secret, not an access-control system: anybody who has it can pass it
on. It must never be written in this repository — `UnlockCodeLeakTests` compares the codes of the
packages on disk against every tracked file.

## One write path for a table's document

Every write to a `GameDocument` goes through `GameSessionRegistry` under that table's gate:
`MutateDocumentAsync` (read, decide, write), the putting away of a match (finished or lost) or
the cache-backed writers (state snapshots, chat, voice). All of them refresh the cached copy. A
write that went straight to the repository left the cache stale, and the next snapshot written
on top of it undid the change.

Nothing saves a document it read earlier. A handler that must wait for something before it can
write (a package to be staged, a match to be dealt) decides again inside `MutateDocumentAsync`,
on the document read under the gate, and changes only its own fields: a seat's secret and code
for a claim, the rules or the language for the host, the match fields for a start. A copy read
first and saved whole undid whatever had been written in between, and that is how a lost match
that had just been put away came back as running, and how a seat that had just closed the
notice about it owed it again (`StaleTableWriteTests`). There is no writer outside the
registry: even the account merge, which re-points seats across every table an account sits at,
asks the store only which tables those are and changes each one through `MutateDocumentAsync`
(`GameSessionRegistry.ReassignSeatsAsync`).

A start decides again as well, and not only who may press it. The match is dealt from the table
as it was read, over several awaits; the write that makes it live goes ahead only if the table
is still waiting and still has the seats (in order, with their teams), the host, the rules, the
language and the package the match was dealt from (`GameHub.StartRefusal`). Otherwise nothing is
written, what the start made is taken back (the service, the stored content, the claim) and the
host is answered with why (`TABLE_CHANGED` when it is the seats, the rules, the language or the
package that moved) and presses Start again: a document must never seat somebody its
own match does not have, or the other way round. The same taking back is what a start does when
its table was deleted meanwhile, by its own hand, since the deletion had already looked for a
live match and for content before the start had made either.

The gate, the claim to start a match, the live match, the cached document and the connections
are all kept per table, under the table's own id. The stores find a table by its document's id
(`game-<id>`) as well, so every hub method that takes a table id from a client turns it into
the table's own before anything is kept under it (`LobbyInput.TableId`, or the `GameId` of the
document it loaded). Kept under the caller's spelling, one table was two and none of those
exclusions held between them (`TableIdSpellingTests`).

**The server runs as ONE instance.** Game state lives in memory, SignalR has no backplane, and
the gates, timers, presence and limits are per process. Two instances would each hold their own
copy of a game and overwrite each other. Scaling out needs a backplane, a distributed lock and
ETag-conditional writes first; until then, the App Service plan must stay at one instance.

On shutdown, `GameStateFlushOnShutdown` holds the process open until every queued snapshot is
written, so a deployment does not take the last move back.

## The E2E environment

`ASPNETCORE_ENVIRONMENT=E2E` signs anybody in as anybody and scripts the dice. It refuses to
start when `WEBSITE_SITE_NAME` is present, so a mistyped app setting cannot open it on a
deployed instance.

## What the repository cannot check

These live in Azure and GitHub settings, not in code. Verify them by hand after any change to
the infrastructure:

- App Service: HTTPS only, minimum TLS 1.2, FTPS disabled, basic authentication for SCM and FTP
  disabled, one instance.
- Storage account: no public blob access. Cosmos DB: network rules and key rotation.
- GitHub: branch protection on `main`, secret scanning and push protection, and the `production`
  environment's required reviewers.
