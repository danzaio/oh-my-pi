/**
 * Guest side of a collab lobby: the live list of a computer's sessions behind
 * one `/collab all` link, and the links to enter them.
 *
 * Unlike a session's room, a lobby is expected to be away at times (the
 * computer sleeps, no omp runs), so the client keeps trying until its page
 * closes; only the host turning the lobby off, or a bad link, ends it.
 */
import type { LobbyGuestFrame, LobbyHostFrame, LobbyRefusal, LobbySession } from "@oh-my-pi/pi-wire";
import { importRoomKey } from "./codec";
import { encodeBase64Url, LOBBY_PROTO, parseCollabLink } from "./link";
import { CollabSocket } from "./socket";

/**
 * - `offline`: the relay answers but no omp runs on the computer.
 * - `reconnecting`: the relay cannot be reached, or stopped answering.
 */
export type LobbyPhase = "connecting" | "live" | "reconnecting" | "offline" | "ended";

export interface LobbySnapshot {
	phase: LobbyPhase;
	endedReason: string | null;
	/** The computer's name; null until it first answered. */
	host: string | null;
	/** Joined with a view-only link. */
	readOnly: boolean;
	/** The last list received, kept while disconnected; null before the first. */
	sessions: readonly LobbySession[] | null;
}

/** The answer to {@link LobbyClient.open}. `disconnected`: the lobby went away before it answered. */
export type LobbyOpenResult = { link: string } | { refused: LobbyRefusal | "disconnected" };

/** A lobby that leaves a hello unanswered this long is behind a dead connection. */
const ANSWER_TIMEOUT_MS = 8_000;

export class LobbyClient {
	readonly #socket: CollabSocket<LobbyGuestFrame, LobbyHostFrame>;
	readonly #writeToken: string | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #opening = new Map<number, (result: LobbyOpenResult) => void>();
	#reqSeq = 0;
	#answerTimer: Timer | undefined;
	#snapshot: LobbySnapshot = { phase: "connecting", endedReason: null, host: null, readOnly: false, sessions: null };

	/** @throws Error when `roomLink` (a lobby link without its marker) does not parse. */
	constructor(roomLink: string) {
		const parsed = parseCollabLink(roomLink);
		if ("error" in parsed) throw new Error(parsed.error);
		this.#writeToken = parsed.writeToken ? encodeBase64Url(parsed.writeToken) : undefined;
		this.#socket = new CollabSocket({
			wsUrl: parsed.wsUrl,
			role: "guest",
			key: importRoomKey(parsed.key),
			awaitRoom: true,
		});
		this.#socket.onOpen = () => this.#hello();
		this.#socket.onFrame = frame => this.#onFrame(frame);
		this.#socket.onClose = (reason, willReconnect, hostAway) => {
			this.#settleOpening();
			clearTimeout(this.#answerTimer);
			if (this.#snapshot.phase === "ended") return;
			if (!willReconnect) this.#commit({ phase: "ended", endedReason: reason });
			else this.#commit({ phase: hostAway ? "offline" : "reconnecting" });
		};
	}

	connect(): void {
		this.#socket.connect();
	}

	close(): void {
		// Not a state change anyone should see: whoever closes is done with the client.
		this.#listeners.clear();
		this.#socket.close();
	}

	/**
	 * The page came back to the foreground, or the network did. Phones suspend a
	 * background page's connection, sometimes without closing it, so an open one
	 * has to answer again.
	 */
	wake(): void {
		if (this.#socket.isOpen) this.#hello();
		else this.#socket.retryNow();
	}

	/** Ask for a link into `session` as it was listed. */
	open(session: Pick<LobbySession, "instanceId" | "generation">): Promise<LobbyOpenResult> {
		if (this.#snapshot.phase !== "live") return Promise.resolve({ refused: "disconnected" });
		const reqId = ++this.#reqSeq;
		const { promise, resolve } = Promise.withResolvers<LobbyOpenResult>();
		this.#opening.set(reqId, resolve);
		const { instanceId, generation } = session;
		this.#socket.send({ t: "lobby-open", reqId, instanceId, generation });
		return promise;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Stable until the next change. */
	getSnapshot(): LobbySnapshot {
		return this.#snapshot;
	}

	#hello(): void {
		this.#socket.send({ t: "lobby-hello", proto: LOBBY_PROTO, writeToken: this.#writeToken });
		clearTimeout(this.#answerTimer);
		this.#answerTimer = setTimeout(() => this.#socket.reconnect("the computer did not answer"), ANSWER_TIMEOUT_MS);
	}

	#onFrame(frame: LobbyHostFrame): void {
		switch (frame.t) {
			case "lobby-welcome":
				clearTimeout(this.#answerTimer);
				this.#commit({
					phase: "live",
					host: frame.host,
					readOnly: frame.readOnly === true,
					sessions: frame.sessions,
				});
				return;
			case "lobby-sessions":
				this.#commit({ sessions: frame.sessions });
				return;
			case "lobby-link":
				this.#settle(frame.reqId, { link: frame.link });
				return;
			case "lobby-refused":
				this.#settle(frame.reqId, { refused: frame.reason });
				return;
			case "bye":
				this.#end(frame.reason);
				return;
			case "error":
				this.#end(frame.message);
				return;
			default:
				// A newer host's frame.
				return;
		}
	}

	#end(reason: string): void {
		this.#commit({ phase: "ended", endedReason: reason });
		this.#socket.close();
	}

	#settle(reqId: number, result: LobbyOpenResult): void {
		this.#opening.get(reqId)?.(result);
		this.#opening.delete(reqId);
	}

	#settleOpening(): void {
		for (const reqId of this.#opening.keys()) this.#settle(reqId, { refused: "disconnected" });
	}

	#commit(change: Partial<LobbySnapshot>): void {
		this.#snapshot = { ...this.#snapshot, ...change };
		for (const listener of this.#listeners) listener();
	}
}
