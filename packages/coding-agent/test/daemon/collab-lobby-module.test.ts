/**
 * Contract: a `/collab all` link keeps working across daemon and session
 * restarts until the lobby is turned off, and never after. Sessions following
 * the lobby hear when it is turned on or off, not when its unit goes away.
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	type CollabLobbyState,
	collabLobbyModule,
	followCollabLobby,
} from "@oh-my-pi/pi-coding-agent/daemon/modules/collab-lobby";
import { installInMemoryRelay, uninstallInMemoryRelay } from "../collab/helpers/in-memory-relay";
import { enterLobby } from "../collab/helpers/lobby-guest";
import { LocalModuleDaemon } from "../fixtures/local-module-daemon";
import { defer, RELAY_URL, runDeferred } from "../helpers/tcodingagen21";

let stateDir: string;

beforeEach(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-collab-lobby-module-"));
	installInMemoryRelay();
});

afterEach(async () => {
	await runDeferred();
	uninstallInMemoryRelay();
	await fs.rm(stateDir, { recursive: true, force: true });
});

/** A daemon process over the test's state dir, which outlives it. */
function startDaemon(): LocalModuleDaemon {
	const daemon = new LocalModuleDaemon(collabLobbyModule, { stateDir, changed() {} });
	defer(() => daemon.stop());
	return daemon;
}

const turnOn = (daemon: LocalModuleDaemon) => daemon.call<CollabLobbyState>("start", { relayUrl: RELAY_URL });
const turnOff = (daemon: LocalModuleDaemon) => daemon.call<boolean>("stop");

/** Follow the lobby as a session does; `next` resolves with each report in turn. */
function follow(daemon: LocalModuleDaemon) {
	const reports: boolean[] = [];
	const waiters: ((on: boolean) => void)[] = [];
	const unfollow = followCollabLobby(
		on => {
			const waiter = waiters.shift();
			if (waiter) waiter(on);
			else reports.push(on);
		},
		async () => daemon,
	);
	defer(unfollow);
	return {
		reports,
		next(): Promise<boolean> {
			const report = reports.shift();
			if (report !== undefined) return Promise.resolve(report);
			const { promise, resolve } = Promise.withResolvers<boolean>();
			waiters.push(resolve);
			return promise;
		},
	};
}

it("opens the same links again in the next daemon", async () => {
	const first = startDaemon();
	const { config } = await turnOn(first);
	await first.stop();

	const session = follow(startDaemon());
	expect(await session.next()).toBe(true);
	const guest = await enterLobby(config, "control");
	expect(await guest.hello()).toMatchObject({ t: "lobby-welcome" });
});

it("does not call the relay unreachable while a reopened lobby is still connecting", async () => {
	const first = startDaemon();
	await turnOn(first);
	await first.stop();
	expect((await turnOn(startDaemon())).relayConnected).toBe(true);
});

it("keeps the links of a lobby that is already on", async () => {
	const daemon = startDaemon();
	const { config } = await turnOn(daemon);
	expect((await turnOn(daemon)).config).toEqual(config);
});

it("forgets its links for good once turned off", async () => {
	const first = startDaemon();
	const session = follow(first);
	expect(await session.next()).toBe(false);
	const { config } = await turnOn(first);
	expect(await session.next()).toBe(true);
	const guest = await enterLobby(config, "control");
	await guest.hello();

	expect(await turnOff(first)).toBe(true);
	expect(await session.next()).toBe(false);
	expect(await guest.next()).toMatchObject({ t: "bye" });
	await first.stop();

	const second = startDaemon();
	expect(await follow(second).next()).toBe(false);
	const renewed = (await turnOn(second)).config;
	expect(renewed.roomId).not.toBe(config.roomId);
	expect(renewed.key).not.toBe(config.key);
	expect(renewed.writeToken).not.toBe(config.writeToken);
});

it("does not report a daemon that stopped as a lobby turned off", async () => {
	const daemon = startDaemon();
	await turnOn(daemon);
	const session = follow(daemon);
	expect(await session.next()).toBe(true);
	await daemon.stop();
	await Bun.sleep(0);
	expect(session.reports).toEqual([]);
});
