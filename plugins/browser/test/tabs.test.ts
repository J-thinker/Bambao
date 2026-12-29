import { describe, expect, it } from "vitest";
import { BrowserAgent } from "../src/agent.ts";
import type { BrowserCore } from "../src/browser.ts";
import type { Tab } from "../src/tab.ts";

/** A tab showing a dialog: the agent then reports it without reading the page. */
const fakeTab = (id: string) => ({ id, url: "about:blank", title: "", loading: false, crashed: false, navigations: 0, dialog: { type: "alert", message: "x" }, waitFor: async () => true }) as unknown as Tab;

function fakeBrowser() {
	const tabs = new Map<string, Tab>();
	const visited: [string, string][] = [];
	let active: string | undefined;
	const core = {
		ensure: async () => {},
		get activeTab() {
			return active ? tabs.get(active) : undefined;
		},
		tab: (id: string) => tabs.get(id)!,
		hasTab: (id: string) => tabs.has(id),
		newTab: async () => {
			const t = fakeTab(`t${tabs.size + 1}`);
			tabs.set(t.id, t);
			active = t.id;
			return t;
		},
		navigate: async (t: Tab, url: string) => (visited.push([t.id, url]), url),
		setAgentTab: () => {},
	};
	return { core: core as unknown as BrowserCore, visited };
}

describe("tabs per conversation", () => {
	const signal = new AbortController().signal;

	it("leaves another chat's page alone when navigating", async () => {
		const { core, visited } = fakeBrowser();
		const agent = new BrowserAgent(core, () => false, "shots");
		await agent.navigate("b", { url: "https://b.example" }, signal);
		await agent.navigate("a", { url: "https://a.example" }, signal);
		await agent.navigate("b", { url: "https://b.example/2" }, signal);
		await agent.navigate("a", { url: "https://a.example/2" }, signal);
		expect(visited.map(([tab]) => tab)).toEqual(["t1", "t2", "t1", "t2"]);
	});

	it("uses another chat's tab when that tab is named", async () => {
		const { core, visited } = fakeBrowser();
		const agent = new BrowserAgent(core, () => false, "shots");
		await agent.navigate("b", { url: "https://b.example" }, signal);
		await agent.navigate("a", { url: "https://a.example", tab: "t1" }, signal);
		expect(visited.map(([tab]) => tab)).toEqual(["t1", "t1"]);
	});
});
