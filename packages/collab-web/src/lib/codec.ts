/**
 * AES-256-GCM sealing for collab frames (browser-safe vendored mirror of
 * `@oh-my-pi/pi-coding-agent/src/collab/crypto.ts` — WebCrypto only).
 *
 * The room key lives only in the link fragment; the relay sees opaque bytes.
 * Sealed layout: `[12B IV][ciphertext+tag]`.
 */
import { openText, sealText } from "@oh-my-pi/pi-utils/aes-gcm";
import { asStrictBytes } from "@oh-my-pi/pi-utils/bytes";
import type { LobbyGuestFrame, LobbyHostFrame, WireFrame } from "@oh-my-pi/pi-wire";

const AES_ALGORITHM = "AES-GCM";
const KEY_LENGTH = 32;

export function generateRoomKey(): Uint8Array {
	const key = new Uint8Array(KEY_LENGTH);
	crypto.getRandomValues(key);
	return key;
}

export function importRoomKey(raw: Uint8Array): Promise<CryptoKey> {
	if (raw.byteLength !== KEY_LENGTH) {
		throw new Error(`Room key must be ${KEY_LENGTH} bytes, got ${raw.byteLength}`);
	}
	return crypto.subtle.importKey("raw", asStrictBytes(raw), AES_ALGORITHM, false, ["encrypt", "decrypt"]);
}

/** Everything sealed on a relay: session frames and lobby frames. */
export type SealedFrame = WireFrame | LobbyGuestFrame | LobbyHostFrame;

export async function seal(key: CryptoKey, frame: SealedFrame): Promise<Uint8Array> {
	return sealText(key, JSON.stringify(frame));
}

/** Inverse of {@link seal}; the caller names the frames its room carries. Throws on auth failure or malformed input. */
export async function open<Frame extends SealedFrame = WireFrame>(key: CryptoKey, data: Uint8Array): Promise<Frame> {
	return JSON.parse(await openText(key, data)) as Frame;
}
