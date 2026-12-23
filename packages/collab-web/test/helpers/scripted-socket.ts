/** A browser WebSocket whose relay side the test plays by hand. */

const NativeWebSocket = globalThis.WebSocket;

export class ScriptedWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSED = 3;
	readyState = ScriptedWebSocket.CONNECTING;
	onopen?: (event: Event) => void;
	onclose?: (event: CloseEvent) => void;
	onmessage?: (event: MessageEvent) => void;

	constructor() {
		sockets.push(this);
	}

	send(): void {}

	open(): void {
		this.readyState = ScriptedWebSocket.OPEN;
		this.onopen?.(new Event("open"));
	}

	close(code = 1000, reason = "closed"): void {
		if (this.readyState === ScriptedWebSocket.CLOSED) return;
		this.readyState = ScriptedWebSocket.CLOSED;
		this.onclose?.(new CloseEvent("close", { code, reason }));
	}
}

/** Every socket created since {@link installScriptedWebSocket}, in order. */
export const sockets: ScriptedWebSocket[] = [];

export function installScriptedWebSocket(): void {
	Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: ScriptedWebSocket });
}

export function uninstallScriptedWebSocket(): void {
	sockets.length = 0;
	Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: NativeWebSocket });
}
