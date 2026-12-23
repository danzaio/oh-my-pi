import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { Lobby } from "./components/lobby/Lobby";
import { ConnectScreen } from "./components/shell/ConnectScreen";
import { Session } from "./components/shell/Session";
import { GuestClient } from "./lib/client";
import { formatLobbyLink, lobbyRoomLink } from "./lib/link";
import { LobbyClient } from "./lib/lobby-client";
import "./components/shell/shell.css";

const NAME_KEY = "omp.collab.name";

/** What the page is connected to: one session, or a lobby of them. */
interface Connection {
	client: GuestClient | LobbyClient;
	/** What {@link App} connected with, to connect again. */
	link: string;
	name: string;
}

function storedName(): string {
	try {
		return localStorage.getItem(NAME_KEY) ?? "guest";
	} catch {
		return "guest";
	}
}

/** Deep link = everything after the FIRST `#` (legacy links carry a second `#` inside the fragment). */
function hashLink(): string | null {
	const href = window.location.href;
	const i = href.indexOf("#");
	if (i < 0 || i + 1 >= href.length) return null;
	return href.slice(i + 1);
}

export function App(): ReactNode {
	const [connection, setConnection] = useState<Connection | null>(null);
	const [connectError, setConnectError] = useState<string | null>(null);

	const connect = useCallback((input: string, name: string): void => {
		const room = lobbyRoomLink(input);
		const link = room === null ? input : formatLobbyLink(room);
		let client: GuestClient | LobbyClient;
		try {
			client = room === null ? new GuestClient(link, name) : new LobbyClient(room);
		} catch (err) {
			setConnectError(err instanceof Error ? err.message : String(err));
			return;
		}
		client.connect();
		try {
			localStorage.setItem(NAME_KEY, name);
		} catch {
			// storage unavailable (private mode) — non-fatal
		}
		window.location.hash = link;
		setConnectError(null);
		setConnection(prev => {
			prev?.client.close();
			return { client, link, name };
		});
	}, []);

	const leave = useCallback((): void => {
		setConnection(prev => {
			prev?.client.close();
			return null;
		});
		history.replaceState(null, "", window.location.pathname + window.location.search);
	}, []);

	// Visual Viewport: adjust app height to fit screen space when mobile keyboard opens.
	useEffect(() => {
		const vv = window.visualViewport;
		if (!vv) return;

		const updateHeight = () => {
			document.documentElement.style.setProperty("--viewport-height", `${vv.height}px`);
			window.scrollTo(0, 0);
		};

		updateHeight();
		vv.addEventListener("resize", updateHeight);
		vv.addEventListener("scroll", updateHeight);

		return () => {
			vv.removeEventListener("resize", updateHeight);
			vv.removeEventListener("scroll", updateHeight);
		};
	}, []);

	// Deep link: a page load with a hash auto-connects.
	useEffect(() => {
		const link = hashLink();
		if (link) connect(link, storedName());
	}, [connect]);

	useEffect(() => {
		if (!connection) document.title = "omp collab";
	}, [connection]);

	if (!connection) {
		return <ConnectScreen defaultName={storedName()} error={connectError} onConnect={connect} />;
	}
	const { client, link, name } = connection;
	const reconnect = (): void => connect(link, name);
	if (client instanceof LobbyClient) {
		return <Lobby client={client} displayName={name} onRetry={reconnect} onLeave={leave} />;
	}
	return <Session client={client} onLeave={leave} onRejoin={reconnect} />;
}
