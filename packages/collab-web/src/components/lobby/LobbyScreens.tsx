import type { LobbySession } from "@oh-my-pi/pi-wire";
import { ChevronLeft, ChevronRight, Eye, MonitorOff, TerminalSquare, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import type { LobbyPhase, LobbySnapshot } from "../../lib/lobby-client";
import { groupSessions, type SessionGroup, sessionFolder, sessionTitle } from "../../lib/lobby-list";
import { OmpMark } from "../shell/OmpMark";
import { ThemeToggle } from "../shell/ThemeToggle";

const PHASE_LABEL: Record<LobbyPhase, string> = {
	connecting: "Connecting",
	live: "Live",
	reconnecting: "Reconnecting",
	offline: "Offline",
	ended: "Ended",
};

/** What a session waits for; hosts that do not say which kind are just waiting. */
function askLabel(kind: LobbySession["inputKind"]): string {
	return kind === "approval" ? "Approval" : kind === "ask" ? "Question" : "Input";
}

export interface LobbyListProps {
	lobby: LobbySnapshot;
	/** Why the user is back here without having asked. */
	notice: string | null;
	onOpen(instanceId: string): void;
	onRetry(): void;
	onLeave(): void;
}

export function LobbyList({ lobby, notice, onOpen, onRetry, onLeave }: LobbyListProps): ReactNode {
	const { phase, host, sessions, readOnly } = lobby;
	return (
		<div className="lb-app">
			<div className="sh-ambient" />
			<header className="lb-bar">
				<OmpMark />
				<h1 className="lb-host">{host ?? "omp"}</h1>
				{readOnly && (
					<span className="sh-chip" title="you opened a view-only link">
						view only
					</span>
				)}
				<span className={`sh-status sh-status-${phase}`} title={`connection: ${PHASE_LABEL[phase]}`}>
					<span className={`sh-dot sh-dot-${phase}`} />
					{PHASE_LABEL[phase]}
				</span>
				<ThemeToggle />
			</header>
			<main className="lb-main">
				{notice && (
					<p className="lb-notice" role="status">
						{notice}
					</p>
				)}
				{phase === "ended" ? (
					<Blank
						icon={<Unplug size={22} />}
						title="Not shared anymore"
						text={lobby.endedReason ?? "The link ended."}
					>
						<button type="button" className="sh-btn sh-btn-primary" onClick={onRetry}>
							Try again
						</button>
						<button type="button" className="sh-btn" onClick={onLeave}>
							New link
						</button>
					</Blank>
				) : phase === "offline" ? (
					<Offline host={host} />
				) : sessions === null ? (
					<Skeleton />
				) : sessions.length === 0 ? (
					<Blank
						icon={<TerminalSquare size={22} />}
						title="No open sessions"
						text={`Start omp on ${host ?? "the computer"} and it shows up here.`}
					/>
				) : (
					groupSessions(sessions).map(group => (
						<Group
							key={group.kind}
							group={group}
							readOnly={readOnly}
							disabled={phase !== "live"}
							onOpen={onOpen}
						/>
					))
				)}
			</main>
		</div>
	);
}

interface GroupProps {
	group: SessionGroup;
	readOnly: boolean;
	disabled: boolean;
	onOpen(instanceId: string): void;
}

function Group({ group, readOnly, disabled, onOpen }: GroupProps): ReactNode {
	return (
		<section className={`lb-group lb-group-${group.kind}`}>
			<h2 className="lb-group-title">
				{group.label}
				<span className="lb-group-count">{group.sessions.length}</span>
			</h2>
			<ul className="lb-rows">
				{group.sessions.map(session => (
					<li key={session.instanceId}>
						<button
							type="button"
							className="lb-row"
							disabled={disabled}
							onClick={() => onOpen(session.instanceId)}
							title={session.cwd}
						>
							<span className={`lb-state lb-state-${group.kind}`} />
							<span className="lb-row-text">
								<span className="lb-row-title">{sessionTitle(session)}</span>
								<span className="lb-row-meta">
									<span className="lb-row-folder">{sessionFolder(session)}</span>
									{session.model && <span className="lb-row-model">{session.model}</span>}
								</span>
							</span>
							{session.inputRequired && <span className="lb-ask">{askLabel(session.inputKind)}</span>}
							{!readOnly && session.access === "view" && (
								<Eye className="lb-row-view" size={16} aria-label="view only" />
							)}
							<ChevronRight className="lb-row-chevron" size={18} aria-hidden />
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

interface LobbyMessageProps {
	lobby: LobbySnapshot;
	/** Title of the session being entered, once known. */
	title: string | null;
	failed: boolean;
	onRetry(): void;
	onBack(): void;
}

/** Stands in for a session that has not been joined yet. */
export function LobbyMessage({ lobby, title, failed, onRetry, onBack }: LobbyMessageProps): ReactNode {
	return (
		<div className="lb-app">
			<div className="sh-ambient" />
			<header className="lb-bar">
				<button type="button" className="sh-btn sh-btn-icon lb-back" onClick={onBack} aria-label="all sessions">
					<ChevronLeft size={20} />
				</button>
				<h1 className="lb-host">{title ?? "session"}</h1>
			</header>
			<main className="lb-main">
				{lobby.phase === "ended" ? (
					<Blank
						icon={<Unplug size={22} />}
						title="Not shared anymore"
						text={lobby.endedReason ?? "The link ended."}
					>
						<button type="button" className="sh-btn" onClick={onBack}>
							All sessions
						</button>
					</Blank>
				) : lobby.phase === "offline" ? (
					<Offline host={lobby.host} />
				) : failed ? (
					<Blank
						icon={<Unplug size={22} />}
						title="Could not open this session"
						text="It is still listed, but it did not answer."
					>
						<button type="button" className="sh-btn sh-btn-primary" onClick={onRetry}>
							Try again
						</button>
						<button type="button" className="sh-btn" onClick={onBack}>
							All sessions
						</button>
					</Blank>
				) : (
					<div className="sh-banner" role="status">
						<span className="sh-banner-dot" />
						Opening session…
					</div>
				)}
			</main>
		</div>
	);
}

function Offline({ host }: { host: string | null }): ReactNode {
	return (
		<Blank
			icon={<MonitorOff size={22} />}
			title={`${host ?? "The computer"} is offline`}
			text="Its sessions come back here as soon as omp runs on it again. If sharing was stopped there, you need a new link."
		/>
	);
}

interface BlankProps {
	icon: ReactNode;
	title: string;
	text: string;
	children?: ReactNode;
}

function Blank({ icon, title, text, children }: BlankProps): ReactNode {
	return (
		<div className="lb-blank" role="status">
			<span className="lb-blank-icon">{icon}</span>
			<p className="lb-blank-title">{title}</p>
			<p className="lb-blank-text">{text}</p>
			{children && <div className="lb-blank-actions">{children}</div>}
		</div>
	);
}

function Skeleton(): ReactNode {
	return (
		<ul className="lb-rows lb-skeleton" aria-label="Loading sessions">
			<li />
			<li />
			<li />
		</ul>
	);
}
