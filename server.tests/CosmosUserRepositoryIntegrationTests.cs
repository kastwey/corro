using CorroServer.Models;
using CorroServer.Services.Accounts;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace CorroServer.Tests;

/// <summary>
/// Integration tests for <see cref="CosmosUserRepository"/> against the local Cosmos emulator.
/// Gated by <see cref="CosmosFactAttribute"/>, so they run with the emulator up, which CI requires.
///
/// The one behaviour that CANNOT be proven against the in-memory double is the first-sign-in race
/// guard: in memory it is a ConcurrentDictionary, in Cosmos it is the server rejecting a duplicate
/// id. These tests exist mainly to confirm the real store enforces it.
/// </summary>
public class CosmosUserRepositoryIntegrationTests
{
	private static readonly DateTime Now = new(2026, 7, 26, 12, 0, 0, DateTimeKind.Utc);

	private static Task<CosmosUserRepository> NewRepositoryAsync() => Emulators.NewCosmosUserRepositoryAsync();

	private static string UniqueSubject() => "itest-" + Guid.NewGuid().ToString("N")[..12];

	private static UserDocument NewUser(string userId, string subject) => new()
	{
		Id = userId,
		UserId = userId,
		Email = "ana@example.com",
		CreatedAtUtc = Now,
		LastSignInUtc = Now,
		Identities =
		{
			new LinkedIdentity
			{
				Issuer = AuthProviders.Google,
				Subject = subject,
				Email = "ana@example.com",
				LinkedAtUtc = Now,
			},
		},
	};

	[CosmosFact]
	public async Task An_account_round_trips_through_storage()
	{
		var repo = await NewRepositoryAsync();
		var userId = Guid.NewGuid().ToString();
		var subject = UniqueSubject();

		await repo.UpsertUserAsync(NewUser(userId, subject));
		var loaded = await repo.GetUserAsync(userId);

		Assert.NotNull(loaded);
		Assert.Equal("ana@example.com", loaded.Email);
		var identity = Assert.Single(loaded.Identities);
		Assert.Equal(subject, identity.Subject);
		Assert.Equal(AuthProviders.Google, identity.Issuer);

		await repo.DeleteUserAsync(userId);
		Assert.Null(await repo.GetUserAsync(userId));
	}

	[CosmosFact]
	public async Task An_unknown_account_reads_as_null_rather_than_throwing()
	{
		var repo = await NewRepositoryAsync();

		Assert.Null(await repo.GetUserAsync(Guid.NewGuid().ToString()));
		Assert.Null(await repo.GetIdentityLinkAsync(IdentityKey.For(AuthProviders.Google, UniqueSubject())));
	}

	[CosmosFact]
	public async Task Creating_an_identity_link_twice_keeps_the_first_writer()
	{
		// The real race guard: Cosmos rejects the duplicate id, and the loser must receive the
		// STORED document so it adopts the winner's account instead of creating a second one.
		var repo = await NewRepositoryAsync();
		var key = IdentityKey.For(AuthProviders.Google, UniqueSubject());

		var first = await repo.CreateOrGetIdentityLinkAsync(new IdentityLinkDocument
		{
			Id = key,
			IdentityKey = key,
			UserId = "first-writer",
			CreatedAtUtc = Now,
		});

		var second = await repo.CreateOrGetIdentityLinkAsync(new IdentityLinkDocument
		{
			Id = key,
			IdentityKey = key,
			UserId = "second-writer",
			CreatedAtUtc = Now.AddSeconds(1),
		});

		Assert.Equal("first-writer", first.UserId);
		Assert.Equal("first-writer", second.UserId);

		await repo.DeleteIdentityLinkAsync(key);
	}

	[CosmosFact]
	public async Task Concurrent_first_sign_ins_through_the_real_store_create_one_account()
	{
		// The end-to-end version of the guard, driven through the sign-in policy rather than the
		// repository, because that is the path a real double-submitted login takes.
		var repo = await NewRepositoryAsync();
		var service = AccountTestSupport.Service(repo);
		var identity = new ExternalIdentity(AuthProviders.Google, UniqueSubject(), "ana@example.com");

		var results = await Task.WhenAll(
			Enumerable.Range(0, 6).Select(_ => service.SignInAsync(identity, Now)));

		var userId = Assert.Single(results.Select(u => u.UserId).Distinct());

		await service.DeleteAccountAsync(userId, DateTime.UtcNow);
		Assert.Null(await repo.GetIdentityLinkAsync(IdentityKey.For(identity.Issuer, identity.Subject)));
	}

	[CosmosFact]
	public async Task A_subject_containing_a_character_illegal_in_an_id_is_still_storable()
	{
		// Provider subjects are opaque. The key encoding exists so one containing '/' cannot make
		// storage reject the account outright.
		var repo = await NewRepositoryAsync();
		var key = IdentityKey.For(AuthProviders.Microsoft, UniqueSubject() + "/a?b#c");

		var stored = await repo.CreateOrGetIdentityLinkAsync(new IdentityLinkDocument
		{
			Id = key,
			IdentityKey = key,
			UserId = "user-with-awkward-subject",
			CreatedAtUtc = Now,
		});

		Assert.Equal("user-with-awkward-subject", stored.UserId);
		Assert.NotNull(await repo.GetIdentityLinkAsync(key));

		await repo.DeleteIdentityLinkAsync(key);
	}

	[CosmosFact]
	public async Task Deleting_something_that_is_already_gone_succeeds()
	{
		// Erasure has to be safe to retry after a partial failure.
		var repo = await NewRepositoryAsync();

		await repo.DeleteUserAsync(Guid.NewGuid().ToString());
		await repo.DeleteIdentityLinkAsync(IdentityKey.For(AuthProviders.Google, UniqueSubject()));
	}

	// ── conditional writes ────────────────────────────────────────────────────────────────────
	//
	// The in-memory double models these conflicts so the unit tests can interleave requests. This
	// is the proof that the real store refuses the same things — the double agreeing with itself
	// would prove nothing.

	[CosmosFact]
	public async Task A_write_made_from_a_stale_copy_of_an_account_is_refused()
	{
		var repo = await NewRepositoryAsync();
		var userId = Guid.NewGuid().ToString();
		var created = await repo.UpsertUserAsync(NewUser(userId, UniqueSubject()));
		Assert.False(string.IsNullOrEmpty(created.ETag));
		var read = await repo.GetUserAsync(userId);
		Assert.Equal(created.ETag, read!.ETag);

		var first = await repo.TryReplaceUserAsync(read with { Email = "first@example.com" });
		var second = await repo.TryReplaceUserAsync(read with { Email = "second@example.com" });

		Assert.NotNull(first);
		Assert.NotEqual(read.ETag, first.ETag);
		Assert.Null(second);
		Assert.Equal("first@example.com", (await repo.GetUserAsync(userId))!.Email);

		// The version is storage's, not ours: it is never written into the document body.
		var again = await repo.TryReplaceUserAsync(first with { Email = "third@example.com" });
		Assert.Equal("third@example.com", again!.Email);

		await repo.DeleteUserAsync(userId);
		Assert.Null(await repo.TryReplaceUserAsync(again with { Email = "gone@example.com" }));
	}

	[CosmosFact]
	public async Task Concurrent_changes_to_one_account_through_the_real_store_are_all_kept()
	{
		var repo = await NewRepositoryAsync();
		var userId = Guid.NewGuid().ToString();
		await repo.UpsertUserAsync(NewUser(userId, UniqueSubject()));
		var codes = Enumerable.Range(0, 5).Select(i => $"code{i}").ToArray();

		await Task.WhenAll(codes.Select(code => repo.MutateUserAsync(
			userId, user => user with { UnlockCodes = user.UnlockCodes.Append(code).ToList() })));

		var stored = await repo.GetUserAsync(userId);
		Assert.Equal(codes, stored!.UnlockCodes.OrderBy(code => code, StringComparer.Ordinal));

		await repo.DeleteUserAsync(userId);
	}

	[CosmosFact]
	public async Task The_session_fields_of_an_account_round_trip()
	{
		var repo = await NewRepositoryAsync();
		var userId = Guid.NewGuid().ToString();
		var ended = new EndedSession { Id = "session-1", EndedAtUtc = Now };

		await repo.UpsertUserAsync(NewUser(userId, UniqueSubject()) with
		{
			SessionStamp = "stamp-1",
			EndedSessions = new List<EndedSession> { ended },
		});

		var loaded = await repo.GetUserAsync(userId);
		Assert.Equal("stamp-1", loaded!.SessionStamp);
		Assert.Equal(ended, Assert.Single(loaded.EndedSessions));

		await repo.DeleteUserAsync(userId);
	}

	[CosmosFact]
	public async Task A_username_claim_is_taken_over_or_removed_only_by_whoever_read_it_last()
	{
		var repo = await NewRepositoryAsync();
		var handle = "h" + Guid.NewGuid().ToString("N")[..12];
		var created = await repo.CreateOrGetHandleClaimAsync(new HandleClaimDocument
		{
			Id = handle, Handle = handle, UserId = "first", ClaimedAtUtc = Now,
		});
		var loser = await repo.CreateOrGetHandleClaimAsync(new HandleClaimDocument
		{
			Id = handle, Handle = handle, UserId = "second", ClaimedAtUtc = Now,
		});
		Assert.Equal("first", loser.UserId);

		// Two players reach for the released name holding the same read of it.
		var released = await repo.TryReplaceHandleClaimAsync(created with { ReleasedAtUtc = Now });
		var ana = await repo.TryReplaceHandleClaimAsync(released! with { UserId = "ana", ReleasedAtUtc = null });
		var berto = await repo.TryReplaceHandleClaimAsync(released with { UserId = "berto", ReleasedAtUtc = null });

		Assert.Equal("ana", ana!.UserId);
		Assert.Null(berto);

		// Giving a claim back is conditional too: a stale read must not delete somebody's name.
		await repo.DeleteHandleClaimAsync(released);
		Assert.Equal("ana", (await repo.GetHandleClaimAsync(handle))!.UserId);
		await repo.DeleteHandleClaimAsync(ana);
		Assert.Null(await repo.GetHandleClaimAsync(handle));
		await repo.DeleteHandleClaimAsync(ana);
	}

	[CosmosFact]
	public async Task A_login_is_re_pointed_at_another_account_where_create_would_keep_the_old_one()
	{
		var repo = await NewRepositoryAsync();
		var key = IdentityKey.For(AuthProviders.Google, UniqueSubject());
		await repo.CreateOrGetIdentityLinkAsync(new IdentityLinkDocument
		{
			Id = key, IdentityKey = key, UserId = "absorbed", CreatedAtUtc = Now,
		});

		var moved = await repo.ReplaceIdentityLinkAsync(new IdentityLinkDocument
		{
			Id = key, IdentityKey = key, UserId = "survivor", CreatedAtUtc = Now,
		});

		Assert.Equal("survivor", moved.UserId);
		Assert.Equal("survivor", (await repo.GetIdentityLinkAsync(key))!.UserId);

		await repo.DeleteIdentityLinkAsync(key);
	}

	[CosmosFact]
	public async Task An_erasure_marker_is_stored_beside_the_logins_and_never_read_as_one()
	{
		var repo = await NewRepositoryAsync();
		var subject = UniqueSubject();
		var markerId = IdentityKey.ErasureMarkerFor(AuthProviders.Google, subject);

		Assert.Null(await repo.GetErasureMarkerAsync(markerId));
		await repo.UpsertErasureMarkerAsync(new ErasureMarkerDocument
		{
			Id = markerId,
			IdentityKey = markerId,
			HandleChangedAtUtc = Now,
			ExpiresAtUtc = Now + PlayerHandle.ChangeInterval,
			Ttl = 3600,
		});

		var marker = await repo.GetErasureMarkerAsync(markerId);
		Assert.Equal(Now, marker!.HandleChangedAtUtc);
		Assert.Equal(Now + PlayerHandle.ChangeInterval, marker.ExpiresAtUtc);
		// The login it was left for is still simply absent.
		Assert.Null(await repo.GetIdentityLinkAsync(IdentityKey.For(AuthProviders.Google, subject)));

		await repo.DeleteErasureMarkerAsync(markerId);
		Assert.Null(await repo.GetErasureMarkerAsync(markerId));
		await repo.DeleteErasureMarkerAsync(markerId);
	}

	[CosmosFact]
	public async Task Another_account_is_found_by_an_address_only_on_a_login_that_verified_it()
	{
		var repo = await NewRepositoryAsync();
		var address = $"{Guid.NewGuid():N}@example.com";
		UserDocument Account(string issuer, bool verified)
		{
			var userId = Guid.NewGuid().ToString();
			return new UserDocument
			{
				Id = userId,
				UserId = userId,
				Email = address,
				CreatedAtUtc = Now,
				LastSignInUtc = Now,
				Identities =
				{
					new LinkedIdentity
					{
						Issuer = issuer, Subject = UniqueSubject(), Email = address.ToUpperInvariant(),
						EmailVerified = verified, LinkedAtUtc = Now,
					},
				},
			};
		}

		var verified = await repo.UpsertUserAsync(Account(AuthProviders.Google, verified: true));
		var unverified = await repo.UpsertUserAsync(Account(AuthProviders.Microsoft, verified: false));
		var asking = await repo.UpsertUserAsync(Account(AuthProviders.Apple, verified: true));

		var found = await repo.OtherAccountProvidersForEmailAsync(address, asking.UserId);

		// Case does not matter, the asker is never its own match, and an address nobody verified
		// is not evidence of anything.
		Assert.Equal(new[] { AuthProviders.Google }, found);

		foreach (var account in new[] { verified, unverified, asking })
		{
			await repo.DeleteUserAsync(account.UserId);
		}
	}
}
