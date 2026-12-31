import { describe, expect, it, vi } from "vitest";

const noop = () => undefined;
vi.stubGlobal("window", { matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }), addEventListener: noop, removeEventListener: noop, innerWidth: 1200 });
vi.stubGlobal("localStorage", { getItem: () => null, setItem: noop, removeItem: noop });
vi.stubGlobal("document", {
	documentElement: { classList: { add: noop, remove: noop, toggle: noop }, style: { setProperty: noop }, dataset: {} },
	querySelector: () => ({ setAttribute: noop }),
	createElement: () => ({ setAttribute: noop }),
	head: { append: noop },
	addEventListener: noop,
	removeEventListener: noop,
	visibilityState: "visible",
});
const store = await import("../src/lib/store.ts");
const { useStore } = store;

const session = (id: string) => ({ id, messages: [], tools: {} }) as never;

describe("side panel follows the conversation", () => {
	it("keeps tabs per conversation and folds without closing", () => {
		useStore.setState({ session: session("a"), opening: null });
		store.openFile("x.ts", "/p", 1);
		expect(useStore.getState().workbench.tabs).toHaveLength(1);

		useStore.setState({ session: session("b") });
		expect(useStore.getState().workbench.tabs).toHaveLength(0);
		store.openFolderTab("/q");
		store.openTerminalTab("/q");
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["folder", "terminal"]);

		// Another conversation on its way: nothing is swapped yet.
		useStore.setState({ session: null, opening: { id: "a" } });
		expect(useStore.getState().workbench.tabs).toHaveLength(2);

		useStore.setState({ session: session("a"), opening: null });
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["file"]);
		useStore.setState({ session: session("b") });
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["folder", "terminal"]);

		// The title-bar button folds the panel (tabs stay), a second press shows it again.
		expect(useStore.getState().workbench.active).toMatch(/^terminal:/);
		store.toggleWorkbenchKind("terminal", "/q");
		expect(useStore.getState().workbench.collapsed).toBe(true);
		expect(useStore.getState().workbench.tabs).toHaveLength(2);
		store.toggleWorkbenchKind("folder", "/q");
		expect(useStore.getState().workbench).toMatchObject({ collapsed: false, active: "folder" });
	});

	it("a new chat's panel goes with it once it gets a session", () => {
		useStore.setState({ session: null, opening: null });
		store.openFolderTab("/n");
		store.withWorkbenchHandoff("c", () => useStore.setState({ session: session("c") }));
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["folder"]);
	});

	it("returns a phone file to the tree that opened it, even with other tabs in between", () => {
		useStore.setState({ session: session("tree"), opening: null });
		store.openFolderTab("/p");
		const tree = useStore.getState().workbench.tabs.find((t) => t.kind === "folder")!;
		store.openBrowserTab();
		store.openFolderTab("/p");
		store.openFile("deep/x.ts", "/p", 7, tree.treeId);
		store.closeWorkbenchTab(useStore.getState().workbench.active!);
		expect(useStore.getState().workbench.active).toBe(tree.id);
		expect(useStore.getState().workbench.tabs[0]).toBe(tree);

		// A different root is a fresh tree, not the file's origin.
		store.openFile("deep/x.ts", "/p", 7, tree.treeId);
		const file = useStore.getState().workbench.active!;
		store.openFolderTab("/q");
		store.activateWorkbenchTab(file);
		store.closeWorkbenchTab(file);
		expect(useStore.getState().workbench.active).toBe("browser");
	});

	it("hands a terminal to the new conversation without sharing it with the next draft", () => {
		useStore.setState({ session: null, opening: null });
		store.openTerminalTab("/p");
		const tab = useStore.getState().workbench.tabs.find((t) => t.kind === "terminal")!;
		store.withWorkbenchHandoff("first", () => useStore.setState({ session: session("first") }));
		store.toggleWorkbenchPanel();
		useStore.setState({ session: null });
		expect(useStore.getState().workbench.tabs).toHaveLength(0);
		store.openTerminalTab("/p");
		expect(useStore.getState().workbench.active).not.toBe(tab.id);
		useStore.setState({ session: session("first") });
		expect(useStore.getState().workbench.tabs[0]).toBe(tab);
		expect(useStore.getState().workbench.collapsed).toBe(true);
	});

	it("draft terminal stays with the draft when the user opens an old chat", () => {
		useStore.setState({ session: null, opening: null, workbench: { tabs: [], active: null } });
		store.openTerminalTab("/p");
		useStore.setState({ session: session("never-visited-old-chat") });
		expect(useStore.getState().workbench.tabs).toHaveLength(0);
		useStore.setState({ session: null });
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["terminal"]);
	});

	it("files and the folder tree of a draft are not carried into an old chat either", () => {
		useStore.setState({ session: null, opening: null, workbench: { tabs: [], active: null } });
		store.openFolderTab("/p");
		store.openFile("a.ts", "/p", 1);
		useStore.setState({ session: session("another-old-chat") });
		expect(useStore.getState().workbench.tabs).toEqual([]);
		useStore.setState({ session: null });
		expect(useStore.getState().workbench.tabs.map((t) => t.kind)).toEqual(["folder", "file"]);
	});

	it("the terminal takes the keyboard only when the user opens it or picks its tab", () => {
		useStore.setState({ session: session("focus"), opening: null, workbench: { tabs: [], active: null } });
		store.openTerminalTab("/p");
		const id = useStore.getState().workbench.active!;
		expect(store.takeTerminalFocus(id)).toBe(true);
		// Showing the pane again (a page closed, the panel unfolded) asks for nothing.
		expect(store.takeTerminalFocus(id)).toBe(false);
		store.openFolderTab("/p");
		store.activateWorkbenchTab(id);
		expect(store.takeTerminalFocus(id)).toBe(true);
		store.activateWorkbenchTab("folder");
		expect(store.takeTerminalFocus(id)).toBe(false);
	});

	it("closes a shell even if the tab was closed before its open RPC resolved", async () => {
		const rpc = vi.fn().mockResolvedValue({});
		useStore.setState({ session: session("pending"), opening: null, client: { rpc } as never });
		store.openTerminalTab("/p");
		const id = useStore.getState().workbench.active!;
		const shell = Promise.withResolvers<string>();
		store.terminalIds.set(id, shell.promise);
		store.closeWorkbenchTab(id);
		expect(store.terminalIds.has(id)).toBe(false);
		store.openTerminalTab("/p");
		expect(useStore.getState().workbench.active).not.toBe(id);
		shell.resolve("old");
		await shell.promise;
		expect(rpc).toHaveBeenCalledWith("plugin.call", { plugin: "terminal", method: "close", params: { id: "old" } });
		useStore.setState({ client: null });
	});
});
