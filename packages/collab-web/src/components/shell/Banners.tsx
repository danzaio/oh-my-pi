import type { ReactNode } from "react";
import type { ConnectionPhase, GuestSnapshot } from "../../lib/client";

export interface BannersProps {
	phase: ConnectionPhase;
	endedReason: string | null;
	loading: GuestSnapshot["loading"];
	/** The session's computer, while it is known to be offline: its name. */
	offlineHost?: string;
	onRejoin(): void;
	onLeave(): void;
	/** Where {@link onLeave} leads. */
	leaveLabel: string;
}

export function Banners({
	phase,
	endedReason,
	loading,
	offlineHost,
	onRejoin,
	onLeave,
	leaveLabel,
}: BannersProps): ReactNode {
	const progress = loading && loading.total > 0 ? ` ${Math.floor((loading.received / loading.total) * 100)}%` : "";
	if (phase === "connecting" || phase === "waiting") {
		return (
			<div className="sh-banner" role="status">
				<span className="sh-banner-dot" />
				{phase === "connecting" ? "Connecting to relay…" : `Joining session…${progress}`}
			</div>
		);
	}
	if (phase === "reconnecting") {
		return (
			<div className="sh-banner" role="status">
				<span className="sh-banner-dot" />
				{offlineHost ? `${offlineHost} is offline` : `Reconnecting…${progress}`}
			</div>
		);
	}
	if (phase === "ended") {
		return (
			<div className="sh-ended" role="alertdialog" aria-label="session ended">
				<div className="sh-ended-card">
					<div className="sh-ended-title">Session ended</div>
					{endedReason && <div className="sh-ended-reason">{endedReason}</div>}
					<div className="sh-ended-actions">
						<button type="button" className="sh-btn sh-btn-primary" onClick={onRejoin}>
							Rejoin
						</button>
						<button type="button" className="sh-btn" onClick={onLeave}>
							{leaveLabel}
						</button>
					</div>
				</div>
			</div>
		);
	}
	return null;
}
