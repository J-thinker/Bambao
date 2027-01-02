import { LOCK_DISTANCE } from "./drawerGesture.ts";

export const HOLD_MS = 180;

/** Fractions of the track, in prompt order (not absolute message offsets). */
export function tickY(index: number, count: number): number {
	return count < 2 ? 0 : index / (count - 1);
}

export function indexAt(y: number, height: number, count: number): number {
	if (height <= 0 || count < 2) return 0;
	return Math.round(Math.max(0, Math.min(1, y / height)) * (count - 1));
}

/** Only paint buckets. Hit testing always uses the original count. */
export function tickCount(count: number, height: number): number {
	return Math.min(count, 120, Math.max(2, Math.floor(height / 4) + 1));
}

export function scrubAxis(dx: number, dy: number): "wait" | "scrub" | "cancel" {
	if (Math.max(Math.abs(dx), Math.abs(dy)) <= LOCK_DISTANCE) return "wait";
	return Math.abs(dy) > Math.abs(dx) * 1.25 ? "scrub" : "cancel";
}
