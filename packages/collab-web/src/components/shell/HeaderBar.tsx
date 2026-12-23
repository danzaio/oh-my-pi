import type { SessionHeader, SessionState } from "@oh-my-pi/pi-wire";
import { ChevronLeft, LogOut, PanelRight } from "lucide-react";
import type { ReactNode } from "react";
import { memo } from "react";
import type { ConnectionPhase } from "../../lib/client";
import { fmtPercent, shortenPath } from "../../lib/format";
import { OmpMark } from "./OmpMark";
import { ThemeToggle } from "./ThemeToggle";

const PHASE_LABEL: Record<ConnectionPhase, string> = {
	connecting: "Connecting",
	waiting: "Joining",
	live: "Live",
	reconnecting: "Reconnecting",
	ended: "Ended",
};

export interface HeaderBarProps {
	header: SessionHeader | null;
	state: SessionState | null;
	phase: ConnectionPhase;
	readOnly: boolean;
	subCount: number;
	railOpen: boolean;
	onToggleRail(): void;
	onLeave(): void;
	/** Shown while the session has no name of its own. */
	untitled: string;
	/**
	 * Set for a session entered from a lobby: leaving goes back to the list of
	 * sessions, of which this many others wait for an answer.
	 */
	lobbyAttention?: number;
}

/** Memoized on its snapshot fields, so streaming frames that leave them untouched skip it. */
export const HeaderBar = memo(function HeaderBar({
	header,
	state,
	phase,
	readOnly,
	subCount,
	railOpen,
	onToggleRail,
	onLeave,
	untitled,
	lobbyAttention,
}: HeaderBarProps): ReactNode {
	const title = header?.title ?? state?.sessionName ?? untitled;
	const usage = state?.contextUsage;
	let pct: number | null = null;
	if (usage) {
		pct =
			usage.percent ??
			(usage.tokens != null && usage.contextWindow !== null && usage.contextWindow > 0
				? (usage.tokens / usage.contextWindow) * 100
				: null);
	}

	return (
		<header className="sh-header">
			<div className="sh-header-left">
				{lobbyAttention === undefined ? (
					<span className="sh-brand" aria-label="omp collab">
						<OmpMark />
						<span className="sh-brand-slash">/</span>
					</span>
				) : (
					<button
						type="button"
						className="sh-btn sh-btn-icon sh-back"
						onClick={onLeave}
						title="all sessions"
						aria-label={
							lobbyAttention > 0 ? `all sessions, ${lobbyAttention} waiting for an answer` : "all sessions"
						}
					>
						<ChevronLeft size={20} />
						{lobbyAttention > 0 && <span className="sh-badge sh-badge-warn">{lobbyAttention}</span>}
					</button>
				)}
				<span className="sh-title" title={title}>
					{title}
				</span>
				{state?.cwd && (
					<span className="sh-cwd" title={state.cwd}>
						{shortenPath(state.cwd)}
					</span>
				)}
			</div>
			<div className="sh-header-right">
				<span className={`sh-status sh-status-${phase}`} title={`connection: ${phase}`}>
					<span className={`sh-dot sh-dot-${phase}`} />
					{PHASE_LABEL[phase]}
				</span>
				{readOnly && (
					// Beside a lobby session's title a phone has no room for it; the composer says it too.
					<span
						className={lobbyAttention === undefined ? "sh-chip" : "sh-chip sh-chip-meta"}
						title="you joined with a read-only link — watching only"
					>
						read-only
					</span>
				)}
				{state?.model && <span className="sh-chip sh-chip-meta">{state.model.name}</span>}
				{state?.thinkingLevel && <span className="sh-chip sh-chip-meta">{state.thinkingLevel}</span>}
				{pct != null && (
					<span
						className={pct > 80 ? "sh-gauge sh-gauge-warn" : "sh-gauge"}
						title={`context · ${fmtPercent(pct)}`}
					>
						<span className="sh-gauge-track">
							<span className="sh-gauge-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
						</span>
						<span className="sh-gauge-pct">{fmtPercent(pct)}</span>
					</span>
				)}
				{state && state.participants.length > 0 && (
					<span className="sh-avatars">
						{state.participants.map((p, i) => (
							<span
								key={`${p.name}:${i}`}
								className={p.role === "host" ? "sh-avatar sh-avatar-host" : "sh-avatar"}
								title={`${p.name} · ${p.role}${p.readOnly ? " · view-only" : ""}`}
							>
								{(p.name[0] ?? "?").toUpperCase()}
							</span>
						))}
					</span>
				)}
				{/* The lobby's list has its own; here the title needs the room. */}
				{lobbyAttention === undefined && <ThemeToggle />}
				<button
					type="button"
					className={railOpen ? "sh-btn sh-btn-icon sh-btn-on" : "sh-btn sh-btn-icon"}
					onClick={onToggleRail}
					title={railOpen ? "hide agents" : "show agents"}
				>
					<PanelRight size={14} />
					{subCount > 0 && <span className="sh-badge">{subCount}</span>}
				</button>
				{lobbyAttention === undefined && (
					<button type="button" className="sh-btn sh-btn-icon" onClick={onLeave} title="leave session">
						<LogOut size={14} />
					</button>
				)}
			</div>
		</header>
	);
});
