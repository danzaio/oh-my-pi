/**
 * CLI handlers for local Collab discovery, explicit link retrieval, and the
 * lobby that shares every session. Listing returns metadata only; capabilities
 * travel over authenticated IPC only when a caller requests a link.
 */
import { errorMessage, formatAge } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";
import { lobbyWebLink } from "../collab/lobby";
import {
	COLLAB_REGISTRY_VERSION,
	type CollabHostSnapshot,
	type CollabListOptions,
	type CollabResolvedLink,
	listCollabHosts,
	resolveCollabHostLink,
} from "../collab/registry";
import { cfgCollabWebUrl, collabRelayUrl } from "../collab/settings";
import { Settings } from "../config/settings";
import { closeDaemonClient } from "../daemon/client";
import { startCollabLobby, stopCollabLobby } from "../daemon/modules/collab-lobby";
import { sanitizeDisplayLine } from "../extensibility/inventory/display-text";
import { encodeQr, qrHalfBlocks } from "../ui/transcript/figures/qr";
import { shortenPath } from "../utils/render-utils";

export interface CollabListCommandArgs {
	/** Emit deterministic machine-readable JSON. */
	json: boolean;
	/** Registry overrides (tests). */
	registry?: CollabListOptions;
}

export interface CollabLinkCommandArgs {
	selector: string;
	/** Request a view-only link instead of control access. */
	view: boolean;
	json: boolean;
	/** Registry overrides (tests). */
	registry?: CollabListOptions;
}

export interface CollabAllCommandArgs {
	/** Print the link whose guests can only watch. */
	view: boolean;
	/** Turn the lobby off instead. */
	stop: boolean;
	json: boolean;
}

/** Versioned top-level JSON shape for `omp collab list --json`. */
export interface CollabListJsonOutput {
	version: number;
	hosts: CollabHostSnapshot[];
}

/** Versioned capability response for `omp collab all --json`. */
export interface CollabAllJsonOutput {
	version: number;
	url: string;
	relayConnected: boolean;
}

/** Versioned capability response for `omp collab link --json`. */
export interface CollabLinkJsonOutput extends CollabResolvedLink {
	version: number;
}

export async function runCollabListCommand(
	args: CollabListCommandArgs,
	print: (line: string) => void = line => console.log(line),
): Promise<void> {
	const hosts = await listCollabHosts(args.registry);
	if (args.json) {
		const output: CollabListJsonOutput = { version: COLLAB_REGISTRY_VERSION, hosts };
		print(JSON.stringify(output, null, 2));
		return;
	}

	if (hosts.length === 0) {
		print(chalk.dim("No active Collab hosts."));
		return;
	}

	print(chalk.green(`${hosts.length} active Collab ${hosts.length === 1 ? "host" : "hosts"}`));
	for (const host of hosts) {
		// Session names and POSIX paths come from other processes and may carry
		// tabs, newlines, or escape bytes; keep each on one clean line.
		const name = host.sessionName ? sanitizeDisplayLine(host.sessionName) : "";
		const sessionId = sanitizeDisplayLine(host.sessionId);
		const session = name ? `${name} (${sessionId})` : sessionId;
		const cwd = sanitizeDisplayLine(shortenPath(host.cwd));
		const guests = host.participants - 1;
		const details = [
			`pid ${host.pid}`,
			`gen ${host.generation}`,
			host.model ? sanitizeDisplayLine(`${host.model.provider}/${host.model.id}`) : "no model",
			`started ${formatAge(Math.round((Date.now() - host.startedAt) / 1000)) || "just now"}`,
			`${guests} ${guests === 1 ? "guest" : "guests"}`,
			host.access,
			`relay ${host.relayConnected ? "connected" : "reconnecting"}`,
		];
		if (host.inputRequired) details.push("input required");
		if (host.busy !== null) details.push(host.busy ? "working" : "idle");
		print("");
		print(`${host.instanceId}  ${session}  ${chalk.dim(cwd)}`);
		print(`  ${chalk.dim(details.join(" · "))}`);
	}
	print(chalk.dim("Get a link: omp collab link <instanceId|pid> [--view]"));
}

export async function runCollabLinkCommand(
	args: CollabLinkCommandArgs,
	print: (line: string) => void = line => console.log(line),
): Promise<void> {
	const link = await resolveCollabHostLink(args.selector, args.view ? "view" : "control", args.registry);
	if (args.json) {
		const output: CollabLinkJsonOutput = { version: COLLAB_REGISTRY_VERSION, ...link };
		print(JSON.stringify(output, null, 2));
		return;
	}
	print(link.url);
}

/** Share every session on this machine behind one link, or stop doing so. */
export async function runCollabAllCommand(args: CollabAllCommandArgs): Promise<void> {
	try {
		if (args.stop) {
			const stopped = await stopCollabLobby();
			console.log(stopped ? "Stopped sharing all sessions; the link no longer works." : "Not sharing all sessions.");
			return;
		}
		const settings = await Settings.init();
		const lobby = await startCollabLobby(collabRelayUrl(settings));
		const url = lobbyWebLink(lobby.config, args.view ? "view" : "control", cfgCollabWebUrl.get(settings) || "");
		if (args.json) {
			const output: CollabAllJsonOutput = {
				version: COLLAB_REGISTRY_VERSION,
				url,
				relayConnected: lobby.relayConnected,
			};
			console.log(JSON.stringify(output, null, 2));
			return;
		}
		if (process.stdout.isTTY) {
			// Fixed colors, not the terminal's: scanners need dark modules on a light ground.
			for (const row of qrHalfBlocks(encodeQr(url), "dark")) console.log(chalk.black.bgWhite(row));
		}
		console.log(url);
		if (!lobby.relayConnected) {
			console.error(chalk.yellow("The relay is unreachable right now; retrying in the background."));
		}
		if (process.stdout.isTTY) {
			console.log(chalk.dim("Lists every open omp session. Turn it off: omp collab all --stop"));
		}
	} catch (error) {
		console.error(chalk.red(`error: ${errorMessage(error)}`));
		process.exitCode = 1;
	} finally {
		await closeDaemonClient();
	}
}
