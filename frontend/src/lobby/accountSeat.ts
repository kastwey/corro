import { SavedGameInfo } from '../models.js';
import { SavedGame } from '../sessionUtils.js';

/**
 * A row for a table the account holds but this browser has never stored. It carries no
 * credentials — deliberately: an EMPTY secret is what tells `resumeSavedGame` there is nothing
 * to resume and the seat has to be claimed first. Everything shown comes from the seat the
 * server pointed at.
 */
export function seatFromAccountTable(info: SavedGameInfo): SavedGame {
	const seat = info.players.find(p => p.id === info.yourPlayerId);
	return {
		gameId: info.gameId,
		playerId: info.yourPlayerId ?? '',
		playerSecretId: '',
		playerName: seat?.name ?? '',
		token: seat?.token ?? '',
		board: info.board,
		isHost: seat?.isHost ?? false,
		updatedAt: Date.parse(info.createdAt) || Date.now(),
	};
}
