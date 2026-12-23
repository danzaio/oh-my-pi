import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { useSnapshot, useWake } from "../../lib/use-snapshot";
import type { ToolRenderHost } from "../../tool-render";
import { AgentDrawer } from "../agents/AgentDrawer";
import { AgentsPanel } from "../agents/AgentsPanel";
import { Transcript } from "../transcript/Transcript";
import { Banners } from "./Banners";
import { Composer } from "./Composer";
import { HeaderBar } from "./HeaderBar";
import { Toasts } from "./Toasts";
import "./shell.css";

export interface SessionProps {
	client: GuestClient;
	/** Leave the session; from a lobby, back to its list. */
	onLeave(): void;
	onRejoin(): void;
	/** Set for a session entered from a lobby. */
	lobby?: {
		/** How the lobby lists the session. */
		title: string;
		/** Other sessions that wait for an answer. */
		attention: number;
		/** The room ended and its successor is being looked for. */
		recovering: boolean;
		/** Name of the computer while it is offline. */
		offlineHost?: string;
	};
}

export function Session({ client, onLeave, onRejoin, lobby }: SessionProps): ReactNode {
	const snap = useSnapshot(client);
	useWake(client);
	const [railOpen, setRailOpen] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const autoOpenedRef = useRef(false);

	const subCount = useMemo(() => snap.agents.filter(a => a.kind === "sub").length, [snap.agents]);

	// Task-card agent chips drill into the same drawer the rail uses.
	const agentIds = useMemo(() => new Set(snap.agents.map(a => a.id)), [snap.agents]);
	const toolHost = useMemo<ToolRenderHost>(
		() => ({
			hasAgent: id => agentIds.has(id),
			openAgent: id => {
				if (agentIds.has(id)) setSelectedId(id);
			},
		}),
		[agentIds],
	);

	// Auto-open the rail the first time a subagent appears.
	useEffect(() => {
		if (subCount > 0 && !autoOpenedRef.current) {
			autoOpenedRef.current = true;
			setRailOpen(true);
		}
	}, [subCount]);

	const untitled = lobby?.title ?? "session";
	const title = snap.header?.title ?? snap.state?.sessionName ?? untitled;
	useEffect(() => {
		document.title = `${title} · omp collab`;
	}, [title]);

	const drawerAgent = selectedId != null ? snap.agents.find(a => a.id === selectedId) : undefined;
	const toggleRail = useCallback(() => setRailOpen(open => !open), []);
	const closeDrawer = useCallback(() => setSelectedId(null), []);
	const phase = lobby?.recovering && snap.phase === "ended" ? "reconnecting" : snap.phase;

	return (
		<div className="sh-app">
			<div className="sh-ambient" />
			<HeaderBar
				header={snap.header}
				state={snap.state}
				phase={phase}
				readOnly={snap.readOnly}
				subCount={subCount}
				railOpen={railOpen}
				onToggleRail={toggleRail}
				onLeave={onLeave}
				untitled={untitled}
				lobbyAttention={lobby?.attention}
			/>
			<main className="sh-main">
				<section className="sh-panel" data-rail={railOpen ? "true" : "false"}>
					<div className="sh-transcript">
						<Transcript
							entries={snap.entries}
							stream={snap.stream}
							streamDone={snap.streamDone}
							activeTools={snap.activeTools}
							working={snap.working}
							host={toolHost}
							phase={phase}
						/>
					</div>
					<Composer
						client={client}
						phase={phase}
						readOnly={snap.readOnly}
						uiRequest={snap.uiRequest}
						working={snap.working}
						queuedMessageCount={snap.state?.queuedMessageCount ?? 0}
					/>
				</section>
				{railOpen && (
					<>
						<div className="sh-rail-backdrop" onClick={() => setRailOpen(false)} />
						<aside className="sh-rail">
							<AgentsPanel
								agents={snap.agents}
								progress={snap.progress}
								lifecycle={snap.lifecycle}
								selectedId={selectedId}
								onSelect={setSelectedId}
							/>
						</aside>
					</>
				)}
			</main>
			{drawerAgent && (
				<>
					<div className="ag-drawer-backdrop" onClick={closeDrawer} />
					<AgentDrawer
						agent={drawerAgent}
						progress={snap.progress.get(drawerAgent.id)}
						lifecycle={snap.lifecycle.get(drawerAgent.id)}
						client={client}
						readOnly={snap.readOnly}
						host={toolHost}
						onClose={closeDrawer}
					/>
				</>
			)}
			<Banners
				phase={phase}
				endedReason={snap.endedReason}
				loading={snap.loading}
				offlineHost={lobby?.offlineHost}
				onRejoin={onRejoin}
				onLeave={onLeave}
				leaveLabel={lobby ? "All sessions" : "New link"}
			/>
			<Toasts notices={snap.notices} />
		</div>
	);
}
