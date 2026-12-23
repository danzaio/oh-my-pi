/**
 * `collab-lobby` daemon module: runs this machine's `/collab all` lobby
 * (`collab/lobby.ts`) in the one process every omp session shares, so its link
 * outlives the session that turned it on.
 *
 * One global unit. Every interactive session holds a tunnel to it and hosts
 * itself while the lobby is on ({@link followCollabLobby}); the last session to
 * leave closes the lobby's room with the unit. The lobby's relay and secrets
 * are stored in the module's state dir until it is turned off, so the next
 * session, or a restarted daemon, opens the same room and a link saved on a
 * phone works again.
 *
 * The client half lives here too so both ends of the contract stay in one file.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import { errorMessage, isEnoent, isRecord, logger } from "@oh-my-pi/pi-utils";
import { CollabLobby, createLobbyConfig, LobbyConfig } from "../../collab/lobby";
import { lineReader } from "../../irc/mesh-protocol";
import { writeFileAtomically } from "../../utils/atomic-file";
import { daemonClient, openTunnel } from "../client";
import type { DaemonModule, ModuleContext, ModuleTunnel, ModuleUnit } from "../module";
import { type DaemonClient, type DaemonTunnel, GLOBAL_SCOPE, type OpenRequest, type UnitPolicy } from "../protocol";

/** Unit kind and `caps` key. */
export const COLLAB_LOBBY_KIND = "collab-lobby";
/** Bumped on incompatible changes to the call methods or {@link LobbyDown}. */
export const COLLAB_LOBBY_VERSION = 1;

/** Outlives a quick restart of the only session, so a phone in the lobby keeps its connection. */
const IDLE_MS = 60_000;
const POLICY: UnitPolicy = { hold: "leases", idleMs: IDLE_MS, onIdle: "stop", restart: "no", survive: "none" };
const UNIT: OpenRequest = { kind: COLLAB_LOBBY_KIND, scope: GLOBAL_SCOPE, key: "lobby" };
/** Delay before a session follows the lobby again after its tunnel closed. */
const REJOIN_DELAY_MS = 1_000;
/** Relay and secrets of the lobby that is on, in the module's state dir. */
const CONFIG_FILE = "lobby.json";

/** Unit → session: whether the lobby is on; sent on attach and on every change. */
interface LobbyDown {
	t: "lobby";
	on: boolean;
}

const StartParams = type({ relayUrl: "string > 0" });

/** The lobby as `start` leaves it. */
export interface CollabLobbyState {
	config: LobbyConfig;
	/** False while the relay is unreachable; the lobby keeps retrying. */
	relayConnected: boolean;
}

class CollabLobbyUnit implements ModuleUnit {
	readonly ready: Promise<void>;
	readonly exited: Promise<{ exitCode?: number; reason?: string }>;
	readonly #exit = Promise.withResolvers<{ exitCode?: number; reason?: string }>();
	readonly #configPath: string;
	readonly #tunnels = new Set<ModuleTunnel>();
	#lobby: CollabLobby | undefined;
	/** Restore, start, and stop run one at a time. */
	#ops: Promise<unknown>;

	constructor(
		readonly context: ModuleContext,
		readonly id: string,
	) {
		this.#configPath = path.join(context.stateDir, CONFIG_FILE);
		this.exited = this.#exit.promise;
		this.ready = this.#restore();
		this.#ops = this.ready;
	}

	get label(): string {
		return this.#lobby ? "collab lobby" : "collab lobby (off)";
	}

	pids(): number[] {
		return [];
	}

	busy(): boolean {
		return false;
	}

	attach(tunnel: ModuleTunnel): void {
		this.#tunnels.add(tunnel);
		tunnel.start(
			() => {},
			() => this.#tunnels.delete(tunnel),
		);
		this.#tell(tunnel);
	}

	/** Turn the lobby on at `relayUrl`. One already there is kept, and with it every link handed out. */
	start(relayUrl: string): Promise<CollabLobbyState> {
		return this.#serialized(async () => {
			const current = this.#lobby;
			if (current?.config.relayUrl === relayUrl) {
				// One reopened just now may still be connecting; the caller warns only of a relay that does not answer.
				await current.opened().catch(() => {});
				return { config: current.config, relayConnected: current.relayConnected };
			}
			const next = new CollabLobby(createLobbyConfig(relayUrl));
			try {
				await next.start();
				await next.opened();
				await writeFileAtomically(this.#configPath, JSON.stringify(next.config));
			} catch (error) {
				await next.stop();
				throw error;
			}
			this.#set(next);
			await current?.stop("This computer moved its sessions to another relay.");
			return { config: next.config, relayConnected: true };
		});
	}

	/** Turn the lobby off and forget its secrets, so no link to it works again. Resolves with whether it was on. */
	stopSharing(): Promise<boolean> {
		return this.#serialized(async () => {
			await fs.rm(this.#configPath, { force: true });
			const lobby = this.#lobby;
			this.#set(undefined);
			await lobby?.stop("This computer stopped sharing its sessions.");
			return lobby !== undefined;
		});
	}

	/** The unit goes away (idle, daemon shutdown or upgrade) while the lobby stays on for the next one. */
	async stop(reason: string): Promise<void> {
		await this.#serialized(async () => {
			await this.#lobby?.stop();
			for (const tunnel of this.#tunnels) tunnel.close();
			this.#tunnels.clear();
		});
		this.#exit.resolve({ reason });
	}

	#serialized<T>(op: () => Promise<T>): Promise<T> {
		const run = this.#ops.then(op);
		this.#ops = run.catch(() => {});
		return run;
	}

	async #restore(): Promise<void> {
		try {
			const config = LobbyConfig(await Bun.file(this.#configPath).json());
			if (config instanceof type.errors) throw new Error(config.summary);
			const lobby = new CollabLobby(config);
			await lobby.start();
			this.#lobby = lobby;
		} catch (error) {
			if (!isEnoent(error)) logger.warn("collab lobby: could not reopen it", { error: errorMessage(error) });
		}
	}

	#set(lobby: CollabLobby | undefined): void {
		this.#lobby = lobby;
		for (const tunnel of this.#tunnels) this.#tell(tunnel);
		this.context.changed(this.id);
	}

	#tell(tunnel: ModuleTunnel): void {
		const message: LobbyDown = { t: "lobby", on: this.#lobby !== undefined };
		tunnel.send(`${JSON.stringify(message)}\n`);
	}
}

export const collabLobbyModule: DaemonModule = {
	kind: COLLAB_LOBBY_KIND,
	version: COLLAB_LOBBY_VERSION,
	policy: () => POLICY,
	open: (context, request) => new CollabLobbyUnit(context, request.unitId),
	async call(_context, method, params, _client, target) {
		const unit = target?.unit;
		if (!(unit instanceof CollabLobbyUnit)) throw new Error("collab-lobby calls need its unit");
		if (method === "stop") return unit.stopSharing();
		if (method !== "start") throw new Error(`unknown collab-lobby method: ${method}`);
		const start = StartParams(params);
		if (start instanceof type.errors) throw new Error(`invalid collab-lobby start: ${start.summary}`);
		return unit.start(start.relayUrl);
	},
};

// ── Client half ──────────────────────────────────────────────────────

async function callLobby<T>(method: "start" | "stop", params?: typeof StartParams.infer): Promise<T> {
	const daemon = await daemonClient();
	if (daemon.welcome.caps[COLLAB_LOBBY_KIND] !== COLLAB_LOBBY_VERSION) {
		throw new Error(
			"The running omp daemon is from another omp version. Restart every open omp session, then try again.",
		);
	}
	const { unit, lease } = await daemon.open(UNIT);
	try {
		return await daemon.call<T>(COLLAB_LOBBY_KIND, method, params, { unit: unit.id });
	} finally {
		if (lease) void daemon.release(lease).catch(() => {});
	}
}

/** Turn this machine's lobby on, or find the one already on at `relayUrl`. */
export function startCollabLobby(relayUrl: string): Promise<CollabLobbyState> {
	return callLobby("start", { relayUrl });
}

/** Turn this machine's lobby off, revoking its links. Resolves with whether it was on. */
export function stopCollabLobby(): Promise<boolean> {
	return callLobby("stop");
}

/** How {@link followCollabLobby} reaches the daemon; the default suits production. */
export type LobbyDaemon = Pick<DaemonClient, "welcome" | "open" | "release" | "attach" | "onReconnect">;

/**
 * Report whether the lobby is on, now and on every change, until the returned
 * function is called. Following keeps an enabled lobby's room open. Reports
 * nothing while the daemon is unreachable: a restarting daemon is not a lobby
 * that was turned off.
 */
export function followCollabLobby(
	onChange: (on: boolean) => void,
	connect: () => Promise<LobbyDaemon> = daemonClient,
): () => void {
	const lifetime = new AbortController();
	const { signal } = lifetime;
	let daemon: LobbyDaemon | undefined;
	let offReconnect: (() => void) | undefined;
	let link: { tunnel: DaemonTunnel; lease: string | undefined } | undefined;
	let joining = false;

	const drop = (): void => {
		const dropped = link;
		link = undefined;
		dropped?.tunnel.close();
		if (dropped?.lease) void daemon?.release(dropped.lease).catch(() => {});
	};
	const join = async (): Promise<void> => {
		if (joining || link || signal.aborted) return;
		joining = true;
		try {
			daemon ??= await connect();
			if (signal.aborted) return;
			// Leases and tunnels die with the daemon connection. Registered before the caps
			// check: the daemon that answers next may be the build that has the module.
			offReconnect ??= daemon.onReconnect(() => {
				drop();
				void join();
			});
			if (daemon.welcome.caps[COLLAB_LOBBY_KIND] !== COLLAB_LOBBY_VERSION) return;
			const opened = await openTunnel(daemon, UNIT, signal);
			link = opened;
			// Following never keeps the process alive.
			opened.tunnel.unref();
			opened.tunnel.start(
				lineReader(message => {
					if (link !== opened || !isRecord(message) || message.t !== "lobby") return;
					if (typeof message.on === "boolean") onChange(message.on);
				}),
				() => {
					if (link !== opened) return;
					drop();
					if (!signal.aborted) setTimeout(() => void join(), REJOIN_DELAY_MS).unref();
				},
			);
			if (signal.aborted) drop();
		} catch (error) {
			if (!signal.aborted) logger.debug("collab lobby unavailable", { error: errorMessage(error) });
		} finally {
			joining = false;
		}
	};
	void join();
	return () => {
		lifetime.abort();
		offReconnect?.();
		drop();
	};
}
