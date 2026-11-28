// commands/index.ts - Command Handler infrastructure for frontend

import type { CommandResponse } from '../models.js';
import type { AnnouncementEvent } from '../gameClient.js';
import type { GameState } from '../models.js';

/**
 * Context passed to command handlers containing all necessary dependencies.
 */
export interface CommandContext {
	gameState: GameState | null;
	myPlayerId: string | null;
	announce: (event: AnnouncementEvent) => void;
	emit: <K extends string>(event: K, data: any) => void;
	updateGameState: (state: GameState) => void;
	/**
	 * Arm the announcement gate for the movement this response starts. A command response
	 * arrives BEFORE the sequencer plays its announcements+state segment, so the gate is
	 * still unarmed here. Call this when the response means "my token is about to travel".
	 * It is idempotent and safe if nothing ends up animating (the gate releases at once).
	 */
	armForMove: () => void;
}

/**
 * Interface for command response handlers.
 * Each response type has its own handler following OCP.
 */
export interface ICommandHandler {
	readonly responseType: string;
	handle(response: CommandResponse, context: CommandContext): void;
}

/**
 * Registry for command handlers.
 * Allows adding new handlers without modifying existing code.
 */
export class CommandHandlerRegistry {
	private handlers = new Map<string, ICommandHandler>();

	register(handler: ICommandHandler): void {
		this.handlers.set(handler.responseType, handler);
	}

	getHandler(responseType: string): ICommandHandler | undefined {
		return this.handlers.get(responseType);
	}

	dispatch(response: CommandResponse, context: CommandContext): boolean {
		if (!response.type) {
			console.warn('CommandResponse without type');
			return false;
		}
		
		const handler = this.handlers.get(response.type);
		if (handler) {
			handler.handle(response, context);
			return true;
		}
		console.warn(`No handler registered for response type: ${response.type}`);
		return false;
	}
}

// Helper to create announcement events
export const createAnnouncement = (
	key: string, 
	vars: Record<string, any> = {}
): AnnouncementEvent => ({ key, vars });

