/**
 * Contract: a phone left on a `/collab all` page finds its way back by itself.
 * The lobby outwaits a computer that is offline, and an open session is
 * followed into its next room, kept through an outage, and given up only once
 * the computer no longer lists it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { LobbySession } from "@oh-my-pi/pi-wire";
import { encodeBase64Url } from "../src/lib/link";
import { LobbyClient, type LobbyOpenResult, type LobbySnapshot } from "../src/lib/lobby-client";
import { groupSessions, sessionTitle } from "../src/lib/lobby-list";
import { LobbyVisit } from "../src/lib/lobby-visit";
import { installScriptedWebSocket, sockets, uninstallScriptedWebSocket } from "./helpers/scripted-socket";

const LINK = `roomroomroom1234#${encodeBase64Url(new Uint8Array(32))}`;

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, "random").mockReturnValue(0.5);
	installScriptedWebSocket();
});

afterEach(() => {
	uninstallScriptedWebSocket();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function session(over: Partial<LobbySession> = {}): LobbySession {
	return {
		instanceId: "one",
		generation: 1,
		sessionName: null,
		cwd: "/work/project",
		model: null,
		startedAt: 1,
		inputRequired: false,
		inputKind: null,
		busy: false,
		access: "control",
		...over,
	};
}

describe("lobby connection", () => {
	let client: LobbyClient;

	beforeEach(() => {
		client = new LobbyClient(LINK);
		client.connect();
	});

	afterEach(() => client.close());

	it("keeps trying a computer that is offline, at least every ten seconds", () => {
		for (let tries = 1; tries <= 12; tries++) {
			expect(sockets).toHaveLength(tries);
			const socket = sockets.at(-1)!;
			socket.open();
			socket.close(4004, "no such room");
			expect(client.getSnapshot().phase).toBe("offline");
			vi.advanceTimersByTime(10_000);
		}
	});

	it("tries at once when the phone wakes up", () => {
		sockets[0]!.close(1006, "");
		expect(client.getSnapshot().phase).toBe("reconnecting");
		client.wake();
		expect(sockets).toHaveLength(2);
	});

	it("replaces a connection that looks open but no longer answers", () => {
		sockets[0]!.open();
		client.wake();
		vi.advanceTimersByTime(10_000);
		expect(client.getSnapshot().phase).toBe("reconnecting");
		expect(sockets[0]!.readyState).toBe(WebSocket.CLOSED);
		expect(sockets).toHaveLength(2);
	});
});

describe("open session", () => {
	let listeners: Set<() => void>;
	let snapshot: LobbySnapshot;
	let answer: LobbyOpenResult;
	let asked: number[];
	let visit: LobbyVisit;

	function change(over: Partial<LobbySnapshot>): void {
		snapshot = { ...snapshot, ...over };
		for (const listener of listeners) listener();
	}

	/** Let answers of the lobby arrive. */
	async function flush(): Promise<void> {
		for (let hop = 0; hop < 5; hop++) await Promise.resolve();
	}

	async function openVisit(first: LobbyOpenResult = { link: LINK }): Promise<void> {
		answer = first;
		visit = new LobbyVisit(
			{
				getSnapshot: () => snapshot,
				subscribe: listener => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				open: async ({ generation }) => {
					asked.push(generation);
					return answer;
				},
			},
			"one",
			"tester",
		);
		await flush();
	}

	beforeEach(() => {
		listeners = new Set();
		asked = [];
		snapshot = { phase: "live", endedReason: null, host: "desk", readOnly: false, sessions: [session()] };
	});

	afterEach(() => visit.close());

	it("follows the session into the room that replaces its own", async () => {
		await openVisit();
		const { client: first } = visit.getSnapshot();
		// Never joined: the room is final about not existing anymore.
		sockets[0]!.close(4004, "no such room");
		change({ sessions: [session({ generation: 2 })] });
		await flush();
		expect(asked).toEqual([1, 2]);
		expect(visit.getSnapshot().status).toBe("joined");
		expect(visit.getSnapshot().client).not.toBe(first);
	});

	it("reports a session whose process died without a goodbye as gone", async () => {
		await openVisit();
		sockets[0]!.open();
		sockets[0]!.close(4001, "room closed");
		change({ sessions: [] });
		expect(visit.getSnapshot().status).not.toBe("gone");
		vi.advanceTimersByTime(10_000);
		expect(visit.getSnapshot().status).toBe("gone");
	});

	it.each([
		["the session is still listed", {}],
		["the computer is offline and cannot tell", { phase: "offline", sessions: [] }],
	] as const)("keeps a session that lost its connection while %s", async (_name, lobby) => {
		await openVisit();
		const { client } = visit.getSnapshot();
		sockets[0]!.open();
		sockets[0]!.close(4001, "room closed");
		change(lobby);
		vi.advanceTimersByTime(20_000);
		expect(visit.getSnapshot()).toEqual({ client, status: "joined" });
	});

	it("offers another try when the session does not answer", async () => {
		await openVisit({ refused: "unreachable" });
		expect(visit.getSnapshot().status).toBe("failed");
		answer = { link: LINK };
		visit.retry();
		await flush();
		expect(visit.getSnapshot().status).toBe("joined");
	});
});

describe("session list", () => {
	it("puts sessions that wait for the user first, and does not call an unknown state idle", () => {
		const groups = groupSessions([
			session({ instanceId: "idle" }),
			session({ instanceId: "unknown", busy: null }),
			session({ instanceId: "working", busy: true }),
			session({ instanceId: "asking", busy: true, inputRequired: true, inputKind: "ask" }),
		]);
		expect(groups.map(group => [group.kind, ...group.sessions.map(({ instanceId }) => instanceId)])).toEqual([
			["attention", "asking"],
			["working", "working"],
			["idle", "idle"],
			["open", "unknown"],
		]);
	});

	it("keeps rows in place whatever order the computer lists them in", () => {
		const older = session({ instanceId: "older", startedAt: 1 });
		const newer = session({ instanceId: "newer", startedAt: 2 });
		expect(groupSessions([older, newer])).toEqual(groupSessions([newer, older]));
	});

	it.each([
		["C:\\Users\\dev\\shop", "shop"],
		["/home/dev/shop/", "shop"],
	])("names an unnamed session in %s after its folder", (cwd, title) => {
		expect(sessionTitle({ sessionName: null, cwd })).toBe(title);
	});
});
