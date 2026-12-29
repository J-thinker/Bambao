import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { definePlugin } from "@bambao/plugin-sdk";
import type { FolderEntry, FolderListing } from "@bambao/protocol";
import { type GrepHit, grepFiles } from "./grep.ts";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const MAX_ENTRIES = 2000;
/** The viewer shows this much of a text file; a larger one would be cut short by saving it. */
const MAX_EDIT = 1024 * 1024;
/** Heavy or generated folders are listed but flagged, so the UI can dim them like Claude Desktop does. */
const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".turbo", ".cache", "target", "__pycache__", ".venv", "venv", ".idea", ".vscode"]);
const MAX_SCAN = 20000;
const INDEX_TTL = 5000;
const indexes = new Map<string, { at: number; files: FolderEntry[] }>();

/** Subsequence score: lower is better, -1 for no match. */
function score(rel: string, name: string, q: string): number {
	const r = rel.toLowerCase();
	const n = name.toLowerCase();
	if (!q) return 0;
	if (n === q) return 1;
	if (n.startsWith(q)) return 2;
	if (n.includes(q)) return 3;
	if (r.includes(q)) return 4;
	let i = 0;
	for (const c of r) if (c === q[i] && ++i === q.length) return 5;
	return -1;
}

function inside(path: string, root: string): boolean {
	const rel = relative(norm(root), norm(path));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export default definePlugin({
	name: "folder",
	version: "0.1.0",
	// Only adds a title-bar button and a viewer tab; nothing depends on it.
	optional: true,
	setup(ctx) {
		/** Whether `real` lies in a folder the app itself knows. What a client names never counts by itself. */
		const known = async (real: string): Promise<boolean> => {
			for (const r of [...(await ctx.folders()), ctx.cwd]) {
				// A folder that no longer exists contains nothing.
				const root = await realpath(r).catch(() => undefined);
				if (root && inside(real, root)) return true;
			}
			return false;
		};

		/** The real path of the session's folder, if it is one the app knows; clients may not name any other. */
		const allowedRoot = async (p: Record<string, unknown>): Promise<string | undefined> => {
			const root = await realpath(str(p.cwd) || ctx.cwd).catch(() => undefined);
			return root && (await known(root)) ? root : undefined;
		};

		/** A new name for an entry: one path segment, nothing that climbs out of its folder. */
		const cleanName = (v: unknown): string => {
			const name = str(v).trim();
			if (!name || name === "." || name === ".." || /[\\/:*?"<>|\0]/.test(name)) throw new Error("名称无效");
			return name;
		};

		/** The real path of `path` (or of its folder when it does not exist yet), required to lie strictly inside the session's folder. */
		const writable = async (p: Record<string, unknown>, path: string, mustExist: boolean): Promise<{ root: string; target: string }> => {
			const root = await allowedRoot(p);
			if (!root) throw new Error("只能操作已添加工作区内的文件");
			if (!path || path.includes("\0")) throw new Error("路径无效");
			const abs = resolve(root, path);
			// A link is judged by where its own folder lies, so removing or renaming a link never touches what it points at.
			const parent = await realpath(dirname(abs)).catch(() => undefined);
			if (!parent || !inside(parent, root)) throw new Error("路径不在当前文件夹内");
			const target = join(parent, basename(abs));
			if (norm(target) === norm(root)) throw new Error("不能操作根文件夹本身");
			if (mustExist) await stat(target).catch(() => { throw new Error("文件或文件夹不存在"); });
			return { root, target };
		};

		/** Create an empty file or a folder named `name` inside the folder `parent`. */
		ctx.rpc("create", async (p): Promise<{ path: string }> => {
			const name = cleanName(p.name);
			const dir = str(p.parent);
			const root = await allowedRoot(p);
			if (!root) throw new Error("只能操作已添加工作区内的文件");
			const { target } = await writable(p, join(dir ? resolve(root, dir) : root, name), false);
			if (await stat(target).then(() => true, () => false)) throw new Error("同名文件或文件夹已存在");
			if (p.dir === true) await mkdir(target);
			else await writeFile(target, "", { flag: "wx" });
			return { path: target };
		});

		/** Rename a file or folder inside its own folder. */
		ctx.rpc("rename", async (p): Promise<{ path: string }> => {
			const { target } = await writable(p, str(p.path), true);
			const to = join(dirname(target), cleanName(p.name));
			if (norm(to) !== norm(target) && (await stat(to).then(() => true, () => false))) throw new Error("同名文件或文件夹已存在");
			await rename(target, to);
			return { path: to };
		});

		/** Delete a file, or a folder with everything in it. */
		ctx.rpc("remove", async (p): Promise<{ ok: true }> => {
			const { target } = await writable(p, str(p.path), true);
			await rm(target, { recursive: true, force: false });
			return { ok: true };
		});

		/** Save an edited text file. `base` is the text the edit started from: a file changed since then is left alone. */
		ctx.rpc("write", async (p): Promise<{ ok: true }> => {
			if (typeof p.text !== "string") throw new Error("缺少文件内容");
			const { root, target } = await writable(p, str(p.path), true);
			// A link may point outside the folder, and writing follows it.
			const real = await realpath(target);
			if (!inside(real, root)) throw new Error("路径不在当前文件夹内");
			const info = await stat(real);
			if (!info.isFile() || info.size > MAX_EDIT) throw new Error("只能编辑 1 MB 以内的文本文件");
			let current: string;
			try {
				current = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(real));
			} catch {
				throw new Error("文件不是 UTF-8 编码，无法在这里编辑");
			}
			if (current !== str(p.base)) throw new Error("文件在打开后被改动过，没有保存。请取消编辑后重新打开");
			await writeFile(real, p.text, "utf8");
			return { ok: true };
		});

		/** Text search inside the files of the session's folder (the file tree's `?` mode). */
		ctx.rpc("grep", async (p): Promise<{ hits: GrepHit[] }> => {
			const root = await allowedRoot(p);
			return { hits: root ? await grepFiles(root, str(p.query)) : [] };
		});

		/** Fuzzy file search under the workspace, for @-mentions in the composer. Returns paths relative to the root. */
		ctx.rpc("search", async (p): Promise<{ items: { path: string; dir: boolean }[] }> => {
			const root = await allowedRoot(p);
			if (!root) return { items: [] };

			let idx = indexes.get(root);
			if (!idx || Date.now() - idx.at > INDEX_TTL) {
				const files: FolderEntry[] = [];
				const queue = [root];
				while (queue.length && files.length < MAX_SCAN) {
					const dirPath = queue.shift() as string;
					const dirents = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
					for (const d of dirents) {
						const full = join(dirPath, d.name);
						const isDir = d.isDirectory();
						if (!isDir && !d.isFile()) continue;
						if (isDir && (SKIP_DIRS.has(d.name) || d.name === ".")) continue;
						files.push({ name: d.name, path: relative(root, full).split(sep).join("/"), dir: isDir });
						if (isDir) queue.push(full);
					}
				}
				idx = { at: Date.now(), files };
				indexes.set(root, idx);
			}

			const q = str(p.query).toLowerCase().replace(/\\/g, "/");
			const scored: { e: FolderEntry; s: number }[] = [];
			for (const e of idx.files) {
				const s = score(e.path, e.name, q);
				if (s >= 0) scored.push({ e, s });
			}
			scored.sort((a, b) => a.s - b.s || a.e.path.split("/").length - b.e.path.split("/").length || a.e.path.localeCompare(b.e.path));
			// The composer's @-mention wants a handful; the file tree's filter asks for more.
			const limit = Math.min(Math.max(Math.floor(Number(p.limit)) || 8, 1), 200);
			return { items: scored.slice(0, limit).map(({ e }) => ({ path: e.path, dir: e.dir })) };
		});

		/** Paths come from clients: only folders the app already knows (workspaces, host cwd, the session's cwd) may be listed. */
		ctx.rpc("list", async (p): Promise<FolderListing> => {
			const target = resolve(str(p.cwd) || ctx.cwd, str(p.path) || ".");
			if (target.includes("\0")) throw new Error("路径无效");
			let real: string;
			try {
				real = await realpath(target);
			} catch {
				throw new Error(`文件夹不存在: ${target}`);
			}
			if (!(await known(real))) throw new Error("只能浏览已添加工作区内的文件夹");
			if (!(await stat(real)).isDirectory()) throw new Error("不是文件夹");

			const dirents = await readdir(real, { withFileTypes: true });
			const entries: FolderEntry[] = [];
			for (const d of dirents.slice(0, MAX_ENTRIES)) {
				const path = join(real, d.name);
				let dir = d.isDirectory();
				let size: number | undefined;
				if (d.isSymbolicLink() || d.isFile()) {
					// Follow links for kind only; listing a link never grants access beyond the root (list re-checks).
					const info = await stat(path).catch(() => undefined);
					if (info) {
						dir = info.isDirectory();
						if (info.isFile()) size = info.size;
					}
				} else if (!dir) continue;
				entries.push({ name: d.name, path, dir, size });
			}
			entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
			return { path: real, entries, truncated: dirents.length > MAX_ENTRIES };
		});
	},
});
