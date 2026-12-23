// classic-chess — player emblems, not chess pieces: the six kinds of piece belong to the board,
// and a player shown as one of them would be mistaken for it. Study-room objects and small
// natural emblems in currentColor, each with one accent.
export const id = 'classic-chess';

/** Build the drawings with the package-art API (lib + draw + pictos helpers). */
export default function (art) {
	const { C, Curve, E, G, L, P, R, starPts, T } = art;
	const WHITE = '#ffffff';
	const INK = '#222222';
	const ACC = { red: '#e53935', blue: '#29b6f6', gold: '#fdd835', green: '#43a047', orange: '#fb8c00', brown: '#8d6e63' };
	const line = (sw) => ({ fill: 'none', stroke: 'currentColor', sw, cap: 'round', join: 'round' });

	// One branch of the laurel, drawn on the left and mirrored: leaves in pairs along a curved stem.
	const leaf = (x, y, rot) => P('M0 0C2.2 -1.5 2.6 -4 0.4 -6.4C-1.9 -4.4 -2 -1.7 0 0Z', { transform: `${T.translate(x, y)} ${T.rotate(rot)}` });
	const branch = [
		P('M12 21C6.5 20.4 3.6 16.5 4.2 10.5', line(1.4)),
		leaf(4.3, 10.8, 10), leaf(4.2, 13.4, -42), leaf(4.4, 13, 52), leaf(5.3, 16.6, -62),
		leaf(5.6, 16, 36), leaf(7.6, 19.2, -78), leaf(8, 18.6, 20),
	];

	const tokens = {
		laurel: [
			...branch, G(branch, { transform: 'matrix(-1 0 0 1 24 0)' }),
			L(starPts(12, 9, 5, 3.6, 1.5), { fill: ACC.gold }, true),
		],
		hourglass: [
			R(4, 1.5, 16, 3, 1.2), R(4, 19.5, 16, 3, 1.2),
			P('M6 4.5H18C18 9 15.5 10.5 13.6 12C15.5 13.5 18 15 18 19.5H6C6 15 8.5 13.5 10.4 12C8.5 10.5 6 9 6 4.5Z'),
			P('M8.2 7.2H15.8C15.2 9 13.6 10 12 11.2C10.4 10 8.8 9 8.2 7.2Z', { fill: ACC.gold }),
			P('M8 18.4C8.6 16.4 10.4 15.6 12 14.6C13.6 15.6 15.4 16.4 16 18.4Z', { fill: ACC.gold }),
		],
		compass: [
			C(12, 12, 11), C(12, 12, 8.8, { fill: WHITE }),
			P('M12 4.2V6M12 18V19.8M4.2 12H6M18 12H19.8', { fill: 'none', stroke: INK, sw: 1.3, cap: 'round' }),
			L([[16.8, 7.2], [13.6, 13.6], [10.4, 10.4]], { fill: ACC.red }, true),
			L([[7.2, 16.8], [13.6, 13.6], [10.4, 10.4]], { fill: INK }, true),
			C(12, 12, 1.1, { fill: WHITE }),
		],
		lantern: [
			Curve([[8, 5], [8.6, 1.8], [12, 1], [15.4, 1.8], [16, 5]], line(1.6)),
			P('M7 7.5L9 4.2H15L17 7.5Z'), R(6.2, 7.2, 11.6, 13, 1.4), R(5, 20, 14, 2.6, 1.1),
			R(8.2, 9, 7.6, 9.4, 1, { fill: ACC.gold }),
			P('M12 10.4C14 12.7 14.5 14 14 15.6C13.6 16.8 12.8 17.3 12 17.3C11.2 17.3 10.4 16.8 10 15.6C9.5 14 10.7 13 12 10.4Z', { fill: ACC.red }),
		],
		acorn: [
			P('M5.4 11H18.6C18.8 16.4 15.6 20 12 22.8C8.4 20 5.2 16.4 5.4 11Z'),
			P('M3.4 10.8C3.4 6.8 7 4.6 12 4.6C17 4.6 20.6 6.8 20.6 10.8C20.6 12 19.8 12.4 18.8 12.4H5.2C4.2 12.4 3.4 12 3.4 10.8Z', { fill: ACC.brown }),
			P('M12 5C12 3 12.6 2 14.4 1.4', { fill: 'none', stroke: ACC.brown, sw: 2, cap: 'round' }),
			P('M7.4 7.6L9.6 9.8M11 6.6L13.6 9.8M15 6.8L17.4 9.6', { fill: 'none', stroke: WHITE, sw: 0.9, cap: 'round', opacity: 0.7 }),
			E(9, 15.4, 0.9, 2.4, -12, { fill: WHITE, fo: 0.5 }),
		],
		comet: [
			P('M2.6 2.4C8 4 12.6 6.2 16.4 9.4L9.6 16.2C6.6 12.2 4.2 7.8 2.6 2.4Z', { opacity: 0.55 }),
			P('M7.6 2.8L17 9.6M2.8 8L9.2 17.2', line(1.5)),
			C(15.4, 15.4, 6.6), L(starPts(15.4, 15.4, 5, 4.4, 1.9), { fill: ACC.gold }, true),
		],
		teacup: [
			P('M3 9H17.4V13C17.4 17 14.6 19.4 10.2 19.4C5.8 19.4 3 17 3 13Z'),
			P('M17 10.8C20.4 10 21.8 11.4 21.2 13.4C20.7 15 18.8 15.8 16.4 15.4', line(1.9)),
			E(10.2, 9.2, 7.2, 1.7, 0, { fill: ACC.orange }), R(3.2, 20.2, 14, 2, 1),
			P('M7.4 6.2C6 4.8 8.8 3.6 7.4 1.8M12.4 6.2C11 4.8 13.8 3.6 12.4 1.8', line(1.4)),
		],
		owl: [
			P('M4.4 2C6.6 3.4 9 3.8 12 3.8C15 3.8 17.4 3.4 19.6 2C20.4 5.4 20.4 9 20 13.4C19.4 18.8 16.4 22 12 22C7.6 22 4.6 18.8 4 13.4C3.6 9 3.6 5.4 4.4 2Z'),
			C(8.3, 9, 3.5, { fill: WHITE }), C(15.7, 9, 3.5, { fill: WHITE }),
			C(8.7, 9.2, 1.7, { fill: INK }), C(15.3, 9.2, 1.7, { fill: INK }),
			L([[10.5, 11.4], [13.5, 11.4], [12, 14.4]], { fill: ACC.gold }, true),
			P('M8.6 16.6L10 18L11.4 16.6M12.6 16.6L14 18L15.4 16.6', { fill: 'none', stroke: WHITE, sw: 1.2, cap: 'round', join: 'round', opacity: 0.75 }),
		],
	};

	return { tokens };
}
