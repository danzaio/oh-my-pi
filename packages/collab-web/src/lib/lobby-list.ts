/** How the lobby names and orders the sessions it lists. */
import type { LobbySession } from "@oh-my-pi/pi-wire";

/** Last `count` segments of a POSIX or Windows path, joined with `/`. */
function pathTail(cwd: string, count: number): string {
	return (
		cwd
			.split(/[\\/]+/)
			.filter(Boolean)
			.slice(-count)
			.join("/") || cwd
	);
}

/** The session's own name, else its project's folder. */
export function sessionTitle(session: Pick<LobbySession, "sessionName" | "cwd">): string {
	return session.sessionName?.trim() || pathTail(session.cwd, 1);
}

/** The project folder with its parent, which tells worktrees and namesakes apart. */
export function sessionFolder(session: Pick<LobbySession, "cwd">): string {
	return pathTail(session.cwd, 2);
}

export interface SessionGroup {
	kind: "attention" | "working" | "idle" | "open";
	label: string;
	sessions: LobbySession[];
}

/**
 * The list, most urgent first; empty groups are left out. Within a group the
 * newest room leads, which no status change reorders: rows stay put under a
 * thumb. A host that does not report whether it works is `open`, not idle.
 */
export function groupSessions(sessions: readonly LobbySession[]): SessionGroup[] {
	const groups: SessionGroup[] = [
		{ kind: "attention", label: "Needs you", sessions: [] },
		{ kind: "working", label: "Working", sessions: [] },
		{ kind: "idle", label: "Idle", sessions: [] },
		{ kind: "open", label: "Open", sessions: [] },
	];
	const [attention, working, idle, open] = groups as [SessionGroup, SessionGroup, SessionGroup, SessionGroup];
	for (const session of sessions) {
		const group = session.inputRequired ? attention : session.busy === null ? open : session.busy ? working : idle;
		group.sessions.push(session);
	}
	for (const group of groups) {
		group.sessions.sort((a, b) => b.startedAt - a.startedAt || (a.instanceId < b.instanceId ? -1 : 1));
	}
	return groups.filter(group => group.sessions.length > 0);
}

/** Sessions other than `current` that wait for an answer. */
export function attentionElsewhere(sessions: readonly LobbySession[] | null, current: string): number {
	return sessions?.filter(session => session.inputRequired && session.instanceId !== current).length ?? 0;
}
