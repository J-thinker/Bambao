import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

type Rpc = (p: Record<string, unknown>) => Promise<unknown>;

async function setup() {
	const cwd = await mkdtemp(join(tmpdir(), "fm-"));
	const rpcs = new Map<string, Rpc>();
	const folders: string[] = [];
	plugin.setup({ cwd, folders: async () => folders, rpc: (name: string, fn: Rpc) => rpcs.set(name, fn) } as never);
	const call = (name: string, params: Record<string, unknown>) => (rpcs.get(name) as Rpc)({ cwd, ...params });
	return { cwd, call, folders };
}

describe("folder roots", () => {
	it("does not take the folder a client names on its word", async () => {
		const { call } = await setup();
		const cwd = await mkdtemp(join(tmpdir(), "other-"));
		const path = join(cwd, "secret.txt");
		await writeFile(path, "secret");
		await expect(call("list", { cwd })).rejects.toThrow("只能浏览");
		await expect(call("list", { path: cwd })).rejects.toThrow("只能浏览");
		await expect(call("write", { cwd, path, base: "secret", text: "x" })).rejects.toThrow("只能操作");
		await expect(call("remove", { cwd, path })).rejects.toThrow("只能操作");
		await expect(call("create", { cwd, name: "n" })).rejects.toThrow("只能操作");
		expect(await call("search", { cwd, query: "secret" })).toEqual({ items: [] });
		expect(await call("grep", { cwd, query: "secret" })).toEqual({ hits: [] });
		expect(await readFile(path, "utf8")).toBe("secret");
	});

	it("opens a folder the app knows, such as another chat's", async () => {
		const { call, folders } = await setup();
		const cwd = await mkdtemp(join(tmpdir(), "chat-"));
		await writeFile(join(cwd, "a.txt"), "a");
		folders.push(cwd);
		expect(await call("search", { cwd, query: "a.txt" })).toEqual({ items: [{ path: "a.txt", dir: false }] });
		await call("remove", { cwd, path: join(cwd, "a.txt") });
		await expect(stat(join(cwd, "a.txt"))).rejects.toThrow();
	});
});

describe("folder write", () => {
	it("saves over the text it started from", async () => {
		const { cwd, call } = await setup();
		const path = join(cwd, "a.txt");
		await writeFile(path, "\uFEFFold\r\n");
		await call("write", { path, base: "\uFEFFold\r\n", text: "\uFEFF新的\r\n" });
		expect(await readFile(path, "utf8")).toBe("\uFEFF新的\r\n");
	});

	it("leaves a file alone when it changed since it was opened", async () => {
		const { cwd, call } = await setup();
		const path = join(cwd, "a.txt");
		await writeFile(path, "theirs");
		await expect(call("write", { path, base: "old", text: "mine" })).rejects.toThrow("改动过");
		expect(await readFile(path, "utf8")).toBe("theirs");
	});

	it("refuses a file that is not UTF-8, a missing text and a path outside the folder", async () => {
		const { cwd, call } = await setup();
		const gbk = join(cwd, "gbk.txt");
		await writeFile(gbk, Buffer.from([0xd6, 0xd0]));
		await expect(call("write", { path: gbk, base: "\uFFFD\uFFFD", text: "x" })).rejects.toThrow("UTF-8");
		await expect(call("write", { path: gbk, base: "" })).rejects.toThrow("缺少");
		const outside = join(await mkdtemp(join(tmpdir(), "out-")), "o.txt");
		await writeFile(outside, "o");
		await expect(call("write", { path: outside, base: "o", text: "x" })).rejects.toThrow("不在当前文件夹");
		expect(await readFile(outside, "utf8")).toBe("o");
	});
});

describe("folder remove", () => {
	it("deletes a file and a folder with its content", async () => {
		const { cwd, call } = await setup();
		await writeFile(join(cwd, "a.txt"), "a");
		await mkdir(join(cwd, "d", "e"), { recursive: true });
		await writeFile(join(cwd, "d", "e", "f"), "f");
		await call("remove", { path: join(cwd, "a.txt") });
		await call("remove", { path: join(cwd, "d") });
		await expect(stat(join(cwd, "a.txt"))).rejects.toThrow();
		await expect(stat(join(cwd, "d"))).rejects.toThrow();
	});
});
