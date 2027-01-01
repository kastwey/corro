/**
 * Which table sizes and team layouts the create form offers. Pure arithmetic, so the rules a
 * host is held to can be tested without a form.
 */

/**
 * The player counts a board offers in its range. A board that needs `teams` teams only seats
 * the sizes that split evenly into them with at least two players each; zero means no such
 * requirement, and every size in the range is offered.
 */
export function playerCountChoices(min: number, max: number, teams: number): number[] {
	const counts: number[] = [];
	for (let n = min; n <= max; n++) {
		if (teams > 0 && (n % teams !== 0 || n / teams < 2)) continue;
		counts.push(n);
	}
	return counts;
}

/**
 * The team counts on offer for a table of `players`. A board that requires a team count offers
 * exactly that one, and only when the table splits into it with at least two players each;
 * journey offers every equal split into teams of two or more; every other family offers none.
 */
export function teamCountChoices(players: number, required: number | null, family: string): number[] {
	const counts: number[] = [];
	if (required) {
		if (players % required === 0 && players / required >= 2) counts.push(required);
	} else if (family === 'journey') {
		for (let teams = 2; teams <= players / 2; teams++) {
			if (players % teams === 0) counts.push(teams);
		}
	}
	return counts;
}
