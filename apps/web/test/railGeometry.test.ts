import { describe, expect, it } from "vitest";
import { indexAt, scrubAxis, tickCount, tickY } from "../src/lib/railGeometry.ts";

describe("mobile prompt rail", () => {
	it("includes both endpoints and clamps drags outside the track", () => {
		expect(tickY(0, 1)).toBe(0);
		expect(tickY(39, 40)).toBe(1);
		expect(indexAt(-100, 500, 40)).toBe(0);
		expect(indexAt(600, 500, 40)).toBe(39);
		expect(indexAt(250, 500, 40)).toBe(20);
		expect(indexAt(0, 0, 0)).toBe(0);
	});
	it("merges dense ticks without quantizing the preview", () => {
		expect(tickCount(40, 500)).toBe(40);
		expect(tickCount(800, 500)).toBe(120);
		expect(tickCount(800, 200)).toBe(51);
		for (let i = 0; i < 800; i++) expect(indexAt(tickY(i, 800) * 500, 500, 800)).toBe(i);
	});
	it("ignores jitter and requires a clearly vertical drag in either direction", () => {
		expect(scrubAxis(0, 10)).toBe("wait");
		expect(scrubAxis(3, -11)).toBe("scrub");
		expect(scrubAxis(-8, 11)).toBe("scrub");
		expect(scrubAxis(12, 15)).toBe("cancel");
		expect(scrubAxis(-11, 0)).toBe("cancel");
	});
});
