export const id = 'barrier-town';

export default function ({ P }) {
	const cutout = { fill: 'currentColor', rule: 'evenodd' };
	return {
		tokens: {
			hourglass: [P('M4 2h16v3h-2v2l-4 5 4 5v2h2v3H4v-3h2v-2l4-5-4-5V5H4zm5 3v1l3 4 3-4V5zm3 9-3 4v1h6v-1z', cutout)],
			keyboard: [P('M2 5h20v14H2z M4 7h3v3H4z M8 7h3v3H8z M12 7h3v3h-3z M16 7h4v3h-4z M4 11h3v2H4z M8 11h3v2H8z M12 11h3v2h-3z M16 11h4v2h-4z M6 14h12v3H6z', cutout)],
			magnifier: [P('M3.3 3.3a7.5 7.5 0 0 1 11.6 9.4l7.1 7.1-2.2 2.2-7.1-7.1A7.5 7.5 0 0 1 3.3 3.3zm5.3.6a4.7 4.7 0 1 0 0 9.4 4.7 4.7 0 0 0 0-9.4z', cutout)],
			mouse: [P('M11 1a7 7 0 0 0-6 7v2h6zm2 0v9h6V8a7 7 0 0 0-6-7zM5 12v4a7 7 0 0 0 14 0v-4z', { fill: 'currentColor' })],
		},
	};
}
