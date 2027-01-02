import { describe, expect, it } from "vitest";
import { type ChatTail, mergeHistory } from "../src/lib/chat-store.ts";

const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
const old: ChatTail = {
	id: "s", workspaceId: "w", cwd: "/", runtime: "pi", syncedAt: 1,
	messageOffset: 1, messages: [user("b"), user("c")], marks: [],
	history: { count: 3, anchors: [[0, 1], [2, 3]], digests: [2, 3], keep: 0, start: 1 },
};
const delta: NonNullable<ChatTail["history"]> = { count: 4, anchors: [[0, 1], [3, 4]], digests: [4], keep: 3, start: 2 };

describe("merging a confirmed conversation prefix", () => {
	it("slides the bounded window without duplicating messages", () => {
		expect(mergeHistory(old, delta, 3, [user("d")])).toMatchObject({
			messageOffset: 2, messages: [user("c"), user("d")], marks: [],
			history: { keep: 0, digests: [3, 4] },
		});
	});
	it("refuses missing rows, gaps and inconsistent counts", () => {
		expect(mergeHistory(undefined, delta, 3, [user("d")])).toBeUndefined();
		expect(mergeHistory(old, delta, 3, [])).toBeUndefined();
		expect(mergeHistory(old, { ...delta, start: 0 }, 3, [user("d")])).toBeUndefined();
		expect(mergeHistory(old, { ...delta, digests: [] }, 3, [user("d")])).toBeUndefined();
	});
	it("replaces the suffix after a partial match", () => {
		const merged = mergeHistory(old, { ...delta, start: 1, keep: 2, digests: [8, 4] }, 2, [user("x"), user("d")]);
		expect(merged?.messages).toEqual([user("b"), user("x"), user("d")]);
		expect(merged?.history.digests).toEqual([2, 8, 4]);
	});
	it("drops stale prompts and messages on replacement", () => {
		const fresh = mergeHistory(old, { count: 1, anchors: [[0, 9]], digests: [9], start: 0, keep: 0 }, 0, [user("x")]);
		expect(fresh?.messages).toEqual([user("x")]);
		expect(fresh?.marks).toBeUndefined();
	});
});
