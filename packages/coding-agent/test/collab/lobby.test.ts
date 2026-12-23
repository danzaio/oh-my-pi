/**
 * Contract: the lobby behind `/collab all` never hands a guest more access than
 * the guest's own link carries or the session allows, and only links to the
 * room that guest saw listed.
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CollabLobby, createLobbyConfig } from "@oh-my-pi/pi-coding-agent/collab/lobby";
import {
	type CollabAccess,
	type CollabHostSnapshot,
	publishCollabHost,
} from "@oh-my-pi/pi-coding-agent/collab/registry";
import { defer, RELAY_URL, runDeferred } from "../helpers/tcodingagen21";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";
import { enterLobby } from "./helpers/lobby-guest";

let dir: string;

beforeEach(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-collab-lobby-"));
	installInMemoryRelay();
});

afterEach(async () => {
	await runDeferred();
	uninstallInMemoryRelay();
	await fs.rm(dir, { recursive: true, force: true });
});

const controlUrl = (session: CollabHostSnapshot) => `https://collab.example/#${session.instanceId}.control`;
const viewUrl = (session: CollabHostSnapshot) => `https://collab.example/#${session.instanceId}.view`;

/** Publish a session as its omp process would; the returned snapshot is live. */
async function publishSession(access: CollabAccess): Promise<CollabHostSnapshot> {
	const session: CollabHostSnapshot = {
		instanceId: crypto.randomBytes(8).toString("hex"),
		generation: 1,
		pid: process.pid,
		sessionId: "sess-lobby",
		sessionName: "Lobby session",
		cwd: "/work/project",
		model: { provider: "test", id: "test-model" },
		startedAt: 1_700_000_000_000,
		participants: 1,
		relayConnected: true,
		inputRequired: false,
		busy: false,
		access,
	};
	const publication = await publishCollabHost(
		{
			snapshot: () => session,
			link: wanted =>
				wanted === "view" ? viewUrl(session) : session.access === "control" ? controlUrl(session) : null,
		},
		{ dir, instanceId: session.instanceId },
	);
	defer(() => publication.close());
	return session;
}

async function openLobby(): Promise<CollabLobby> {
	const lobby = new CollabLobby(createLobbyConfig(RELAY_URL), { dir });
	defer(() => lobby.stop());
	await lobby.start();
	await lobby.opened();
	return lobby;
}

it.each([
	["no write token", undefined],
	["another lobby's write token", createLobbyConfig(RELAY_URL).writeToken],
	["a malformed write token", "?"],
])("gives a guest with %s view-only links to sessions that allow control", async (_name, writeToken) => {
	const session = await publishSession("control");
	const guest = await enterLobby((await openLobby()).config, "view", writeToken);
	expect(await guest.hello()).toMatchObject({
		t: "lobby-welcome",
		readOnly: true,
		sessions: [{ instanceId: session.instanceId, access: "view" }],
	});
	expect(await guest.open(session)).toMatchObject({ t: "lobby-link", link: viewUrl(session) });
});

it("gives a full guest what each session allows", async () => {
	const shared = await publishSession("control");
	const watched = await publishSession("view");
	const guest = await enterLobby((await openLobby()).config, "control");
	const welcome = await guest.hello();
	expect(welcome).not.toHaveProperty("readOnly");
	expect(await guest.open(shared)).toMatchObject({ t: "lobby-link", link: controlUrl(shared) });
	expect(await guest.open(watched)).toMatchObject({ t: "lobby-link", link: viewUrl(watched) });
});

it("refuses a link once the listed room was replaced, instead of handing out its successor", async () => {
	const session = await publishSession("control");
	const guest = await enterLobby((await openLobby()).config, "control");
	await guest.hello();
	session.generation = 2;
	expect(await guest.open({ ...session, generation: 1 })).toMatchObject({ t: "lobby-refused", reason: "stale" });
});

it("hands nothing to a connection that has not said hello", async () => {
	const session = await publishSession("control");
	const guest = await enterLobby((await openLobby()).config, "control");
	guest.send({ t: "lobby-open", reqId: 7, instanceId: session.instanceId, generation: 1 });
	expect(await guest.hello()).toMatchObject({ t: "lobby-welcome" });
});
