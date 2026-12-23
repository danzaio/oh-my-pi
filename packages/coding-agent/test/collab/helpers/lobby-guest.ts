/** A wire-speaking guest of a `/collab all` lobby, over the installed in-memory relay. */
import { importRoomKey } from "@oh-my-pi/pi-coding-agent/collab/crypto";
import { type LobbyConfig, lobbyWebLink } from "@oh-my-pi/pi-coding-agent/collab/lobby";
import { type CollabFrame, parseCollabLink } from "@oh-my-pi/pi-coding-agent/collab/protocol";
import type { CollabAccess } from "@oh-my-pi/pi-coding-agent/collab/registry";
import { CollabSocket } from "@oh-my-pi/pi-coding-agent/collab/relay-client";
import {
	encodeBase64Url,
	LOBBY_PROTO,
	type LobbyGuestFrame,
	type LobbyHostFrame,
	type LobbySession,
	lobbyRoomLink,
} from "@oh-my-pi/pi-wire";
import { defer } from "../../helpers/tcodingagen21";

export interface LobbyGuest {
	send(frame: LobbyGuestFrame): void;
	next(): Promise<LobbyHostFrame>;
	/** Say hello and return the answer. */
	hello(): Promise<LobbyHostFrame>;
	/** Ask for a link into `session` and return the answer. */
	open(session: Pick<LobbySession, "instanceId" | "generation">): Promise<LobbyHostFrame>;
}

/** Follow the link `access` of the lobby at `config`; `writeToken` replaces the one that link carries. */
export async function enterLobby(config: LobbyConfig, access: CollabAccess, writeToken?: string): Promise<LobbyGuest> {
	const parsed = parseCollabLink(lobbyRoomLink(lobbyWebLink(config, access, "https://collab.example"))!);
	if ("error" in parsed) throw new Error(parsed.error);
	const token = writeToken ?? (parsed.writeToken && encodeBase64Url(parsed.writeToken));
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "guest", key: await importRoomKey(parsed.key) });
	defer(() => socket.close());
	const queue: LobbyHostFrame[] = [];
	const waiters: ((frame: LobbyHostFrame) => void)[] = [];
	socket.onFrame = received => {
		const frame = received as unknown as LobbyHostFrame;
		const waiter = waiters.shift();
		if (waiter) waiter(frame);
		else queue.push(frame);
	};
	const opened = Promise.withResolvers<void>();
	socket.onOpen = () => opened.resolve();
	socket.connect();
	await opened.promise;
	const next = (): Promise<LobbyHostFrame> => {
		const queued = queue.shift();
		if (queued) return Promise.resolve(queued);
		const { promise, resolve } = Promise.withResolvers<LobbyHostFrame>();
		waiters.push(resolve);
		return promise;
	};
	const send = (frame: LobbyGuestFrame): void => {
		socket.send(frame as unknown as CollabFrame);
	};
	return {
		send,
		next,
		hello() {
			send({ t: "lobby-hello", proto: LOBBY_PROTO, writeToken: token });
			return next();
		},
		open({ instanceId, generation }) {
			send({ t: "lobby-open", reqId: 1, instanceId, generation });
			return next();
		},
	};
}
