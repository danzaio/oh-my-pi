/**
 * The room behind `/collab all`: lists this machine's hosted sessions to its
 * guests and hands out one session's link when a guest opens it.
 *
 * It is one more end-to-end encrypted room on the relay, speaking the lobby
 * frames of `pi-wire` instead of a session's. Everything it knows comes from
 * the local host registry, so it lists exactly what `omp collab list` does.
 * Links are fetched from the session's own process at the moment a guest asks,
 * for the generation that guest saw, and a guest without the lobby's write
 * token only ever receives view-only ones.
 */
import { timingSafeEqual } from "node:crypto";
import * as os from "node:os";
import { type } from "@oh-my-pi/omptype";
import { errorMessage, logger } from "@oh-my-pi/pi-utils";
import {
	decodeBase64Url,
	encodeBase64Url,
	LOBBY_PROTO,
	type LobbyHostFrame,
	type LobbySession,
} from "@oh-my-pi/pi-wire";
import { RelayRetry } from "@oh-my-pi/pi-wire/relay-retry";
import { generateRoomKey, generateWriteToken, importRoomKey } from "./crypto";
import { encodeLobbyFrame, formatCollabLink, formatLobbyWebLink, generateRoomId, parseCollabLink } from "./protocol";
import {
	type CollabAccess,
	type CollabHostSnapshot,
	CollabLinkError,
	type CollabListOptions,
	listCollabHosts,
	resolveCollabHostLink,
} from "./registry";
import { CollabSocket } from "./relay-client";

/** Longest a new lobby waits for the relay before `/collab all` reports a failure. */
const CONNECT_TIMEOUT_MS = 15_000;
/** How often the sessions are listed again while a guest watches. Nothing is polled for an empty room. */
const POLL_INTERVAL_MS = 2_000;

/** Where a lobby is hosted and the secrets of its links; the daemon stores it to reopen the same links. */
export const LobbyConfig = type({
	"+": "delete",
	relayUrl: "string > 0",
	roomId: "string > 0",
	/** Room key and write token, base64url. */
	key: "string > 0",
	writeToken: "string > 0",
});
export type LobbyConfig = typeof LobbyConfig.infer;

const HelloFrame = type({ t: "'lobby-hello'", proto: "number", "writeToken?": "string" });
const OpenFrame = type({ t: "'lobby-open'", reqId: "number", instanceId: "string", generation: "number" });

/** A lobby on `relayUrl` with fresh secrets: links of any earlier one do not open it. */
export function createLobbyConfig(relayUrl: string): LobbyConfig {
	return {
		relayUrl,
		roomId: generateRoomId(),
		key: encodeBase64Url(generateRoomKey()),
		writeToken: encodeBase64Url(generateWriteToken()),
	};
}

/** The browser link of the lobby at `config`; its guests may prompt the sessions with `control`, only watch them with `view`. */
export function lobbyWebLink(config: LobbyConfig, access: CollabAccess, webUrl: string): string {
	const { key, writeToken } = lobbySecrets(config);
	return formatLobbyWebLink(
		config.relayUrl,
		config.roomId,
		key,
		access === "control" ? writeToken : undefined,
		webUrl,
	);
}

function lobbySecrets(config: LobbyConfig): { key: Uint8Array; writeToken: Uint8Array } {
	const key = decodeBase64Url(config.key);
	const writeToken = decodeBase64Url(config.writeToken);
	if (!key || !writeToken) throw new Error("malformed collab lobby secrets");
	return { key, writeToken };
}

function listing(host: CollabHostSnapshot): LobbySession {
	return {
		instanceId: host.instanceId,
		generation: host.generation,
		sessionName: host.sessionName,
		cwd: host.cwd,
		model: host.model?.id ?? null,
		startedAt: host.startedAt,
		inputRequired: host.inputRequired,
		inputKind: host.inputKind ?? null,
		busy: host.busy,
		access: host.access,
	};
}

export class CollabLobby {
	readonly #key: Uint8Array;
	readonly #writeToken: Uint8Array;
	readonly #wsUrl: string;
	readonly #registry: CollabListOptions | undefined;
	readonly #opened = Promise.withResolvers<void>();
	/** Reconnects after a close the socket itself gives up on; a lobby lasts until it is stopped. */
	readonly #retry = new RelayRetry();
	#attempt = 0;
	#socket: CollabSocket | undefined;
	#stopped = false;
	/** Access of each guest that said hello, by relay peer id. */
	readonly #guests = new Map<number, CollabAccess>();
	#sessions: LobbySession[] = [];
	#sessionsJson = "[]";
	/** The listing under way; hellos and the poll share it. */
	#listing: Promise<void> | undefined;
	#pollTimer: NodeJS.Timeout | undefined;

	/** @throws Error when the config names an unusable relay or holds malformed secrets. */
	constructor(
		readonly config: LobbyConfig,
		registry?: CollabListOptions,
	) {
		const { key, writeToken } = lobbySecrets(config);
		const parsed = parseCollabLink(formatCollabLink(config.relayUrl, config.roomId, key, writeToken));
		if ("error" in parsed) throw new Error(parsed.error);
		this.#key = key;
		this.#writeToken = writeToken;
		this.#wsUrl = parsed.wsUrl;
		this.#registry = registry;
		// Only `opened()` callers care; a reopened lobby keeps retrying on its own.
		this.#opened.promise.catch(() => {});
	}

	get relayConnected(): boolean {
		return this.#socket?.isOpen ?? false;
	}

	/** Connect and stay connected until {@link stop}, through any relay outage. */
	async start(): Promise<void> {
		const key = await importRoomKey(this.#key);
		if (this.#stopped) return;
		const socket = new CollabSocket({ wsUrl: this.#wsUrl, role: "host", key });
		this.#socket = socket;
		socket.onOpen = () => {
			this.#attempt = 0;
			this.#opened.resolve();
		};
		// Peer ids start over in a recreated room; its guests say hello again.
		socket.onRoomRecreated = () => this.#guests.clear();
		socket.onControl = message => {
			if (message.t === "peer-left") this.#guests.delete(message.peer);
		};
		socket.onFrame = (frame, peer) => this.#onFrame(frame, peer);
		socket.onClose = (reason, willReconnect) => {
			if (willReconnect || this.#stopped) return;
			// For one: the relay still holds the connection of a daemon that died without closing it.
			logger.debug("collab lobby: relay closed the room; reopening", { reason });
			this.#guests.clear();
			this.#retry.schedule(this.#attempt++, () => socket.connect());
		};
		socket.connect();
	}

	/** Resolves once the relay first opened the room; rejects when it does not in time. */
	async opened(): Promise<void> {
		const timer = setTimeout(
			() => this.#opened.reject(new Error("timed out connecting to the relay")),
			CONNECT_TIMEOUT_MS,
		);
		try {
			await this.#opened.promise;
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Close the room. With a `reason` guests are told the sharing ended; without
	 * one they see a dropped connection and wait for the same lobby to come back.
	 */
	async stop(reason?: string): Promise<void> {
		if (this.#stopped) return;
		this.#stopped = true;
		this.#opened.reject(new Error("the lobby was closed"));
		this.#retry.clear();
		clearTimeout(this.#pollTimer);
		const socket = this.#socket;
		if (!socket) return;
		if (reason !== undefined) {
			socket.send(encodeLobbyFrame({ t: "bye", reason }));
			await socket.flush();
		}
		socket.close();
	}

	#onFrame(frame: unknown, peer: number): void {
		const hello = HelloFrame(frame);
		if (!(hello instanceof type.errors)) {
			void this.#welcome(peer, hello.proto, hello.writeToken);
			return;
		}
		const open = OpenFrame(frame);
		if (open instanceof type.errors) {
			logger.debug("collab lobby: ignoring unknown guest frame", { peer });
			return;
		}
		const access = this.#guests.get(peer);
		if (access) void this.#open(peer, access, open);
	}

	async #welcome(peer: number, proto: number, writeToken: string | undefined): Promise<void> {
		if (proto !== LOBBY_PROTO) {
			this.#send(peer, {
				t: "error",
				message: `protocol mismatch: host speaks v${LOBBY_PROTO}, guest sent v${proto}`,
			});
			return;
		}
		const access = this.#verifyWriteToken(writeToken) ? "control" : "view";
		await this.#list();
		if (this.#stopped || !this.#socket?.isServing(peer)) return;
		this.#guests.set(peer, access);
		this.#send(peer, {
			t: "lobby-welcome",
			proto: LOBBY_PROTO,
			host: os.hostname().split(".")[0]!,
			...(access === "view" ? { readOnly: true } : {}),
			sessions: this.#sessionsFor(access),
		});
		this.#schedulePoll();
	}

	async #open(peer: number, granted: CollabAccess, request: typeof OpenFrame.infer): Promise<void> {
		const { reqId, instanceId, generation } = request;
		const listed = this.#sessions.find(session => session.instanceId === instanceId);
		if (listed?.generation !== generation) {
			this.#send(peer, { t: "lobby-refused", reqId, reason: "stale" });
			return;
		}
		const access = granted === "control" ? listed.access : "view";
		let answer: LobbyHostFrame;
		try {
			const link = await resolveCollabHostLink(instanceId, access, this.#registry);
			answer =
				link.generation === generation
					? { t: "lobby-link", reqId, link: link.url }
					: { t: "lobby-refused", reqId, reason: "stale" };
		} catch (error) {
			if (!(error instanceof CollabLinkError))
				logger.warn("collab lobby: link lookup failed", { error: errorMessage(error) });
			const gone =
				error instanceof CollabLinkError && (error.code === "not_found" || error.code === "stale_generation");
			answer = { t: "lobby-refused", reqId, reason: gone ? "stale" : "unreachable" };
		}
		this.#send(peer, answer);
	}

	/** Refresh {@link #sessions} from the registry; an unreadable registry keeps the last listing. */
	#list(): Promise<void> {
		this.#listing ??= listCollabHosts(this.#registry)
			.then(
				hosts => {
					this.#sessions = hosts.map(listing);
				},
				(error: unknown) => logger.warn("collab lobby: listing sessions failed", { error: errorMessage(error) }),
			)
			.finally(() => {
				this.#listing = undefined;
			});
		return this.#listing;
	}

	#schedulePoll(): void {
		if (this.#pollTimer || this.#stopped) return;
		this.#pollTimer = setTimeout(() => void this.#poll(), POLL_INTERVAL_MS);
	}

	async #poll(): Promise<void> {
		if (this.#guests.size > 0) {
			await this.#list();
			const json = JSON.stringify(this.#sessions);
			if (json !== this.#sessionsJson) {
				this.#sessionsJson = json;
				for (const [peer, access] of this.#guests) {
					this.#send(peer, { t: "lobby-sessions", sessions: this.#sessionsFor(access) });
				}
			}
		}
		this.#pollTimer = undefined;
		if (this.#guests.size > 0) this.#schedulePoll();
	}

	/** The listing as a guest with `access` may use it. */
	#sessionsFor(access: CollabAccess): LobbySession[] {
		return access === "control" ? this.#sessions : this.#sessions.map(session => ({ ...session, access }));
	}

	#send(peer: number, frame: LobbyHostFrame): void {
		this.#socket?.send(encodeLobbyFrame(frame), peer);
	}

	#verifyWriteToken(presented: string | undefined): boolean {
		const bytes = presented === undefined ? null : decodeBase64Url(presented);
		return bytes?.byteLength === this.#writeToken.byteLength && timingSafeEqual(bytes, this.#writeToken);
	}
}
