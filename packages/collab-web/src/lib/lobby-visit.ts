/**
 * One session entered from a lobby, followed for as long as it is on screen.
 *
 * A session's room ends whenever its omp process switches sessions (`/new`,
 * `/resume`) and a successor opens under the next generation. The visit rides
 * that out: it gets a link for the new room from the lobby and joins it, and
 * reports the session as gone only once the lobby stopped listing it.
 */
import type { LobbySession } from "@oh-my-pi/pi-wire";
import { GuestClient } from "./client";
import type { LobbyClient } from "./lobby-client";

/** Covers the lobby's listing interval and the relay connect of a successor room. */
const SETTLE_MS = 8_000;

export interface LobbyVisitSnapshot {
	/** The joined session, also while its room is being replaced; null until the first link arrived. */
	client: GuestClient | null;
	/**
	 * - `opening`: waiting for a first link or a successor room.
	 * - `joined`: {@link client} is current.
	 * - `failed`: the session stays listed but could not be entered; {@link LobbyVisit.retry} tries again.
	 * - `gone`: the session is no longer listed.
	 */
	status: "opening" | "joined" | "failed" | "gone";
}

export class LobbyVisit {
	readonly #listeners = new Set<() => void>();
	readonly #offLobby: () => void;
	#offClient: (() => void) | undefined;
	/** Generation {@link LobbyVisitSnapshot.client} belongs to. */
	#generation: number | undefined;
	/** Generation the lobby refused a link for; it lists another one soon, or none. */
	#refused: number | undefined;
	#asking = false;
	#settleTimer: Timer | undefined;
	#closed = false;
	#snapshot: LobbyVisitSnapshot = { client: null, status: "opening" };

	constructor(
		readonly lobby: Pick<LobbyClient, "getSnapshot" | "open" | "subscribe">,
		readonly instanceId: string,
		readonly displayName: string,
	) {
		this.#offLobby = lobby.subscribe(() => this.#sync());
		this.#sync();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Stable until the next change. */
	getSnapshot(): LobbyVisitSnapshot {
		return this.#snapshot;
	}

	/** Enter the session again after it failed or its room ended. */
	retry(): void {
		this.#generation = undefined;
		this.#refused = undefined;
		this.#commit({ status: "opening" });
		this.#sync();
	}

	close(): void {
		this.#closed = true;
		this.#listeners.clear();
		this.#offLobby();
		this.#offClient?.();
		clearTimeout(this.#settleTimer);
		this.#snapshot.client?.close();
	}

	/** Bring the visit in line with what the lobby lists and how the session's connection is doing. */
	#sync(): void {
		if (this.#closed) return;
		const { client, status } = this.#snapshot;
		const phase = client?.getSnapshot().phase ?? "ended";
		const listed = this.#listed();
		const lobbyLive = this.lobby.getSnapshot().phase === "live";
		// A session that lost its connection finds back by itself, unless its process died without a goodbye:
		// then its client would wait for the room forever, and only the listing tells.
		const recovering = phase === "reconnecting" && (!lobbyLive || listed?.generation === this.#generation);
		if (recovering || (phase !== "ended" && phase !== "reconnecting")) {
			this.#stopSettling();
			if (status !== "joined") this.#commit({ status: "joined" });
			return;
		}
		if (this.#asking) return;
		if (!lobbyLive) {
			// Away, the lobby cannot say whether the session still runs.
			this.#stopSettling();
			if (status !== "opening") this.#commit({ status: "opening" });
			return;
		}
		if (listed && listed.generation !== this.#generation && listed.generation !== this.#refused) {
			void this.#ask(listed);
			return;
		}
		if (status === "failed" || status === "gone") return;
		if (status !== "opening") this.#commit({ status: "opening" });
		this.#settleTimer ??= setTimeout(() => {
			this.#settleTimer = undefined;
			this.#commit({ status: this.#listed() ? "failed" : "gone" });
		}, SETTLE_MS);
	}

	#listed(): LobbySession | undefined {
		return this.lobby.getSnapshot().sessions?.find(session => session.instanceId === this.instanceId);
	}

	async #ask(session: LobbySession): Promise<void> {
		this.#asking = true;
		if (this.#snapshot.status !== "opening") this.#commit({ status: "opening" });
		const result = await this.lobby.open(session);
		this.#asking = false;
		if (this.#closed) return;
		if ("refused" in result) {
			// A lobby that disconnected answers for this generation once it is back.
			if (result.refused !== "disconnected") this.#refused = session.generation;
			if (result.refused === "unreachable") this.#fail();
			else this.#sync();
			return;
		}
		let client: GuestClient;
		try {
			client = new GuestClient(result.link, this.displayName);
		} catch {
			// The host's web URL or relay is not one this client can parse.
			this.#refused = session.generation;
			this.#fail();
			return;
		}
		this.#stopSettling();
		this.#offClient?.();
		this.#snapshot.client?.close();
		this.#generation = session.generation;
		this.#refused = undefined;
		let { phase } = client.getSnapshot();
		this.#offClient = client.subscribe(() => {
			const next = client.getSnapshot().phase;
			if (next === phase) return;
			phase = next;
			this.#sync();
		});
		client.connect();
		this.#commit({ client, status: "joined" });
	}

	#fail(): void {
		this.#stopSettling();
		this.#commit({ status: "failed" });
	}

	#stopSettling(): void {
		clearTimeout(this.#settleTimer);
		this.#settleTimer = undefined;
	}

	#commit(change: Partial<LobbyVisitSnapshot>): void {
		this.#snapshot = { ...this.#snapshot, ...change };
		for (const listener of this.#listeners) listener();
	}
}
