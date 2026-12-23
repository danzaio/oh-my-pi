import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import type { LobbyClient } from "../../lib/lobby-client";
import { attentionElsewhere, sessionTitle } from "../../lib/lobby-list";
import { LobbyVisit } from "../../lib/lobby-visit";
import { useSnapshot, useWake } from "../../lib/use-snapshot";
import { Session } from "../shell/Session";
import { LobbyList, LobbyMessage } from "./LobbyScreens";
import "./lobby.css";

/**
 * The open session is kept in the history entry, not in the URL: the URL stays
 * the lobby's bookmark, while the back gesture leaves a session and a reload
 * stays in it.
 */
function openedSession(): string | null {
	const state: unknown = history.state;
	if (typeof state !== "object" || state === null || !("session" in state)) return null;
	return typeof state.session === "string" ? state.session : null;
}

export interface LobbyProps {
	client: LobbyClient;
	/** Name shown to the hosts of the sessions entered here. */
	displayName: string;
	onRetry(): void;
	onLeave(): void;
}

/** A computer's sessions behind one link: the list, or the session opened from it. */
export function Lobby({ client, displayName, onRetry, onLeave }: LobbyProps): ReactNode {
	const lobby = useSnapshot(client);
	useWake(client);
	const [selected, setSelected] = useState(openedSession);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		const follow = (): void => setSelected(openedSession());
		window.addEventListener("popstate", follow);
		return () => window.removeEventListener("popstate", follow);
	}, []);

	const enter = useCallback((instanceId: string): void => {
		history.pushState({ session: instanceId }, "");
		setNotice(null);
		setSelected(instanceId);
	}, []);
	const back = useCallback((): void => history.back(), []);
	const gone = useCallback((title: string | null): void => {
		setNotice(title ? `“${title}” was closed on the computer.` : "That session was closed on the computer.");
		history.back();
	}, []);

	const waiting = lobby.sessions?.filter(session => session.inputRequired).length ?? 0;
	useEffect(() => {
		if (selected === null)
			document.title = `${waiting > 0 ? `(${waiting}) ` : ""}${lobby.host ?? "omp"} · omp collab`;
	}, [selected, waiting, lobby.host]);

	if (selected === null) {
		return <LobbyList lobby={lobby} notice={notice} onOpen={enter} onRetry={onRetry} onLeave={onLeave} />;
	}
	return (
		<Visit
			key={selected}
			client={client}
			instanceId={selected}
			displayName={displayName}
			onBack={back}
			onGone={gone}
		/>
	);
}

interface VisitProps {
	client: LobbyClient;
	instanceId: string;
	displayName: string;
	onBack(): void;
	onGone(title: string | null): void;
}

function Visit(props: VisitProps): ReactNode {
	const { client, instanceId, displayName } = props;
	const [visit, setVisit] = useState<LobbyVisit | null>(null);
	useEffect(() => {
		const next = new LobbyVisit(client, instanceId, displayName);
		setVisit(next);
		return () => next.close();
	}, [client, instanceId, displayName]);
	return visit && <VisitScreen {...props} visit={visit} />;
}

function VisitScreen({ client, instanceId, visit, onBack, onGone }: VisitProps & { visit: LobbyVisit }): ReactNode {
	const lobby = useSnapshot(client);
	const { client: session, status } = useSnapshot(visit);
	const listed = lobby.sessions?.find(candidate => candidate.instanceId === instanceId);
	// Outlives the listing, to name a session that was closed.
	const [title, setTitle] = useState<string | null>(null);
	const listedTitle = listed ? sessionTitle(listed) : null;
	useEffect(() => {
		if (listedTitle !== null) setTitle(listedTitle);
	}, [listedTitle]);
	useEffect(() => {
		if (status === "gone") onGone(title);
	}, [status, onGone, title]);

	if (session) {
		return (
			<Session
				client={session}
				onLeave={onBack}
				onRejoin={() => visit.retry()}
				lobby={{
					title: listedTitle ?? title ?? "session",
					attention: attentionElsewhere(lobby.sessions, instanceId),
					recovering: status === "opening" && lobby.phase !== "ended",
					offlineHost: lobby.phase === "offline" ? (lobby.host ?? "The computer") : undefined,
				}}
			/>
		);
	}
	return (
		<LobbyMessage
			lobby={lobby}
			title={listedTitle ?? title}
			failed={status === "failed"}
			onRetry={() => visit.retry()}
			onBack={onBack}
		/>
	);
}
