/**
 * Collab lobby: one relay room that lists every omp session a computer hosts,
 * so a single link (a phone bookmark, one QR scan) reaches all of them.
 *
 * The lobby only introduces guests to sessions. It sends metadata, and hands
 * out the link of one session when a guest opens it; the guest then joins that
 * session's own room and speaks the regular collab protocol there. Frames
 * travel sealed in the same envelope as every other collab room.
 */

/** Version carried in `lobby-hello`; the host refuses any other. */
export const LOBBY_PROTO = 1;

/** One hosted session as the lobby lists it. Carries no link. */
export interface LobbySession {
	/** Stable for the omp process, across the rooms it hosts. */
	instanceId: string;
	/** Increments with every room the process starts; a link is bound to one. */
	generation: number;
	sessionName: string | null;
	cwd: string;
	model: string | null;
	/** Epoch ms when the current room opened. */
	startedAt: number;
	/** A question on the host waits for an answer. */
	inputRequired: boolean;
	/** What the most urgent question asks for; null when none waits or its kind is unknown. */
	inputKind: "approval" | "ask" | "dialog" | null;
	/** Whether a turn runs; null when the host does not report it, which is not idle. */
	busy: boolean | null;
	/** What a link from this lobby grants: `control` needs both the guest's write token and a session that allows it. */
	access: "view" | "control";
}

/** Guest → lobby. */
export type LobbyGuestFrame =
	| {
			t: "lobby-hello";
			proto: number;
			/** base64url write token of a full link; without it every link the lobby hands out is view-only. */
			writeToken?: string;
	  }
	| { t: "lobby-open"; reqId: number; instanceId: string; generation: number };

/**
 * Why `lobby-open` got no link: `stale` when the listed room is gone (the next
 * `lobby-sessions` lists its successor, if any), `unreachable` when the session did not answer.
 */
export type LobbyRefusal = "stale" | "unreachable";

/** Lobby → guest. */
export type LobbyHostFrame =
	| { t: "lobby-welcome"; proto: number; host: string; readOnly?: true; sessions: LobbySession[] }
	| { t: "lobby-sessions"; sessions: LobbySession[] }
	| { t: "lobby-link"; reqId: number; link: string }
	| { t: "lobby-refused"; reqId: number; reason: LobbyRefusal }
	| { t: "bye"; reason: string }
	| { t: "error"; message: string };

/** Marks a link as a lobby's. `=` cannot occur in a host name or a room id, so no session link starts with it. */
const LOBBY_LINK_PREFIX = "all=";

/** The lobby form of its room's collab link. */
export function formatLobbyLink(roomLink: string): string {
	return `${LOBBY_LINK_PREFIX}${roomLink}`;
}

/** The room link inside a lobby link, given bare or in a browser URL's fragment; null for any other text. */
export function lobbyRoomLink(text: string): string | null {
	const link = text.slice(text.indexOf("#") + 1).trim();
	return link.startsWith(LOBBY_LINK_PREFIX) ? link.slice(LOBBY_LINK_PREFIX.length) : null;
}
