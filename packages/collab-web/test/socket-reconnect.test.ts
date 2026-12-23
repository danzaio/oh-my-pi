import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import type { GuestClient } from "../src/lib/client";
import { installScriptedWebSocket, sockets, uninstallScriptedWebSocket } from "./helpers/scripted-socket";
import { guestClient } from "./helpers/Ucollabweb1";

let client: GuestClient;

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, "random").mockReturnValue(0.5);
	installScriptedWebSocket();
	client = guestClient();
	client.connect();
	sockets[0]!.open();
});

afterEach(() => {
	client.close();
	uninstallScriptedWebSocket();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("stays reconnecting with backoff while a dropped host recreates the room", () => {
	const first = sockets[0]!;
	expect(client.getSnapshot().phase).toBe("waiting");
	first.onmessage?.(new MessageEvent("message", { data: '{"t":"room-closed"}' }));
	expect(client.getSnapshot().phase).not.toBe("ended");
	first.close(4001, "room closed");
	expect(client.getSnapshot().phase).toBe("reconnecting");

	vi.advanceTimersByTime(1_000);
	const retry = sockets[1]!;
	retry.open();
	retry.close(4004, "no such room");
	expect(client.getSnapshot().phase).toBe("reconnecting");
	vi.advanceTimersByTime(1_000);
	expect(sockets).toHaveLength(2);
	vi.advanceTimersByTime(1_000);
	sockets[2]!.open();
	expect(client.getSnapshot().phase).toBe("reconnecting");
});

it("ends an initial join without retry when the room does not exist", () => {
	sockets[0]!.close(4004, "no such room");
	expect(client.getSnapshot()).toMatchObject({ phase: "ended", endedReason: "no such room" });
	vi.advanceTimersByTime(30_000);
	expect(sockets).toHaveLength(1);
});
