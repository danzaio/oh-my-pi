/** React bindings for the client stores ({@link GuestClient}, lobby list and visit). */
import { useCallback, useEffect, useSyncExternalStore } from "react";

export interface SnapshotStore<Snapshot> {
	subscribe(listener: () => void): () => void;
	/** Must return the same reference until the store changed. */
	getSnapshot(): Snapshot;
}

export function useSnapshot<Snapshot>(store: SnapshotStore<Snapshot>): Snapshot {
	// Stable per store: an inline subscribe makes React unsubscribe and
	// resubscribe on every render.
	const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
	const getSnapshot = useCallback(() => store.getSnapshot(), [store]);
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Tell `client` when the page returns to the foreground or the network comes back; phones cut both all the time. */
export function useWake(client: { wake(): void }): void {
	useEffect(() => {
		const wake = (): void => {
			if (document.visibilityState === "visible") client.wake();
		};
		document.addEventListener("visibilitychange", wake);
		window.addEventListener("online", wake);
		return () => {
			document.removeEventListener("visibilitychange", wake);
			window.removeEventListener("online", wake);
		};
	}, [client]);
}
