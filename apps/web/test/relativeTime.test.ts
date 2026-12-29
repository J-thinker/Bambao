import { describe, expect, it, vi } from "vitest";
import { relativeTime } from "../src/lib/i18n.ts";

// The preferences read the browser at import time; this function takes its language as an argument.
vi.mock("../src/lib/prefs.ts", () => ({ usePrefs: () => "en" }));

describe("relativeTime", () => {
	it("counts forward for a time ahead instead of saying now", () => {
		const at = (ms: number) => new Date(Date.now() + ms).toISOString();
		expect(relativeTime(at(2 * 3_600_000 + 60_000), "en")).toBe("in 2 hours");
		expect(relativeTime(at(-2 * 3_600_000 - 60_000), "en")).toBe("2 hours ago");
		expect(relativeTime(at(10_000), "en")).toBe("now");
	});
});
