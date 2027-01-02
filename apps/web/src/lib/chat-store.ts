import type { ChatMessage, HistoryDelta, PromptMark, RuntimeKind } from "@bambao/protocol";

// Only wire history belongs here. No ActiveSession, editor, file viewer, queue or permission state.
export interface ChatTail {
	id: string;
	cwd: string;
	workspaceId: string;
	name?: string;
	runtime: RuntimeKind;
	messages: ChatMessage[];
	messageOffset: number;
	marks?: PromptMark[];
	syncedAt: number;
	history?: HistoryDelta & { baseSyncedAt?: number };
}

export function historyStamp(old?: ChatTail) {
	const h = old?.history;
	return h ? { count: h.count, anchors: h.anchors } : { count: 0, anchors: [] };
}

function validSamples(h: HistoryDelta) {
	return Array.isArray(h.anchors) && h.anchors.length <= 64 && (!h.count ||
		(h.anchors[0]?.[0] === 0 && h.anchors.at(-1)?.[0] === h.count - 1)) &&
		h.anchors.every((pair, i) => Array.isArray(pair) && Number.isSafeInteger(pair[0]) &&
			pair[0] > (h.anchors[i - 1]?.[0] ?? -1) && Number.isSafeInteger(pair[1]));
}

// Local page-generation guard, never sent back as a digest.
function pageKey(h: HistoryDelta) {
	return JSON.stringify([h.count, h.anchors, h.digests]);
}

/** Normalize a delta into the ordinary bounded tail before handing it to the renderer. */
export function mergeHistory(old: ChatTail | undefined, delta: HistoryDelta, offset: number, messages: ChatMessage[]) {
	const { start, keep, count, digests } = delta;
	if (!validSamples(delta) || !Array.isArray(digests) || ![start, keep, count].every(Number.isSafeInteger) || start < 0 || keep < 0 || start > count) return;
	if (offset !== (keep || start) || offset + messages.length !== count || digests.length !== messages.length) return;
	if (!keep) return { history: delta, messages, messageOffset: start };
	if (!old?.history || old.history.count < keep || old.messageOffset > start || start > keep ||
		old.messages.length + old.messageOffset !== old.history.count || old.history.digests?.length !== old.messages.length) return;
	const from = start - old.messageOffset, to = keep - old.messageOffset;
	return {
		history: { ...delta, keep: 0, baseSyncedAt: old.syncedAt, digests: old.history.digests.slice(from, to).concat(digests) },
		messages: old.messages.slice(from, to).concat(messages), messageOffset: start,
		marks: old.marks,
	};
}

const ttl = 30 * 86400_000;
let connection: Promise<IDBDatabase> | undefined;
let epoch = 0;
function database(): Promise<IDBDatabase> {
	return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
		const req = indexedDB.open("bambao-chat", 1);
		req.onupgradeneeded = () => {
			req.result.createObjectStore("sessions").createIndex("age", "syncedAt");
			req.result.createObjectStore("pages");
		};
		let blocked = false;
		req.onerror = () => reject(req.error);
		req.onblocked = () => { blocked = true; reject(); };
		req.onsuccess = () => {
			const db = req.result;
			if (blocked) { db.close(); connection = undefined; return; }
			db.onclose = () => { connection = undefined; };
			db.onversionchange = () => { db.close(); connection = undefined; };
			resolve(db);
		};
	});
}

function result<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function transact<T>(mode: IDBTransactionMode, run: (sessions: IDBObjectStore, pages: IDBObjectStore) => Promise<T>, retry = true): Promise<T | undefined> {
	const start = epoch;
	try {
		const db = await database();
		if (epoch !== start) return;
		const tx = db.transaction(["sessions", "pages"], mode);
		const done = new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
		const work = run(tx.objectStore("sessions"), tx.objectStore("pages")).catch((err) => {
			// A synchronous clone/put failure must roll back earlier deletes, too.
			try { tx.abort(); } catch { /* already aborted */ }
			throw err;
		});
		const [value] = await Promise.all([work, done]);
		if (epoch === start) return value;
	} catch (err) {
		// Never loop on storage pressure. Evict one least-recently used chat, retry once.
		if (retry && epoch === start && err instanceof DOMException && err.name === "QuotaExceededError") {
			const evicted = await transact("readwrite", async (sessions, pages) => {
				const [oldest] = await result(sessions.index("age").getAllKeys(undefined, 1));
				if (!oldest) return false;
				sessions.delete(oldest);
				pages.delete(pageRange(oldest));
				return true;
			}, false);
			if (evicted && epoch === start) return transact(mode, run, false);
		}
		// Private mode and blocked upgrades are just cache misses.
	}
}

function pageRange(key: IDBValidKey) {
	return IDBKeyRange.bound([key, -1], [key, Infinity]);
}

export function readChat(host: string, id: string) {
	return transact("readonly", async (sessions): Promise<ChatTail | undefined> => {
		const tail: ChatTail | undefined = await result(sessions.get([host, id]));
		if (tail?.id !== id || !(tail.syncedAt > Date.now() - ttl) || !Array.isArray(tail.messages) || !tail.messages.length) return;
		const h = tail.history;
		if (h && (h.count !== tail.messageOffset + tail.messages.length || h.start !== tail.messageOffset ||
			!validSamples(h) || !Array.isArray(h.digests) || h.digests.length !== tail.messages.length)) return;
		return tail;
	});
}

export function saveChat(host: string, tail: ChatTail) {
	return transact("readwrite", async (sessions, pages) => {
		const key = [host, tail.id];
		const old: ChatTail | undefined = await result(sessions.get(key));
		if (old && old.syncedAt > tail.syncedAt) return;
		// [key,-1] guards page writes against another tab replacing the snapshot. The other
		// rows form a contiguous run ending at messageOffset (the tail itself is stored once).
		let first = tail.messageOffset;
		const history = tail.history;
		// If the initial IDB read missed its deadline, a full, identical wire tail and
		// sample set still let us resume rather than downloading every page again.
		const generation = history && pageKey(history);
		const previous = old?.history && pageKey(old.history);
		if (old?.history && history && (history.baseSyncedAt === old.syncedAt || generation === previous) &&
			old.messageOffset <= first && first <= old.history.count) {
			const cursor = await result(pages.get([key, -1]));
			first = cursor?.generation === previous ? cursor.first : old.messageOffset;
			for (let i = old.messageOffset; i < tail.messageOffset; i++) pages.put(old.messages[i - old.messageOffset], [key, i]);
		} else pages.delete(pageRange(key));
		if (history) pages.put({ first, generation }, [key, -1]);
		sessions.put(tail, key);
		return first;
	});
}

export function saveMarks(host: string, id: string, syncedAt: number, marks: PromptMark[]) {
	return transact("readwrite", async (sessions) => {
		const key = [host, id];
		const tail: ChatTail | undefined = await result(sessions.get(key));
		if (tail?.syncedAt === syncedAt) sessions.put({ ...tail, marks }, key);
	});
}

export function forgetChat(host: string, id: string) {
	return transact("readwrite", async (sessions, pages) => {
		sessions.delete([host, id]);
		pages.delete(pageRange([host, id]));
	});
}

export function pruneChats() {
	return transact("readwrite", async (sessions, pages) => {
		const expired = await result(sessions.index("age").getAllKeys(IDBKeyRange.upperBound(Date.now() - ttl)));
		for (const key of expired) {
			sessions.delete(key);
			pages.delete(pageRange(key));
		}
	});
}

export function clearChats() {
	epoch++;
	return transact("readwrite", async (sessions, pages) => {
		sessions.clear();
		pages.clear();
		return true;
	});
}

export function prependPage(host: string, id: string, history: HistoryDelta, offset: number, messages: ChatMessage[], digests?: number[]) {
	if (!messages.length || offset < 0 || digests?.length !== messages.length || history.anchors.some(([i, d]) => i >= offset && i < offset + messages.length && digests[i - offset] !== d)) return;
	return transact("readwrite", async (_, pages) => {
		const key = [host, id];
		const cursor = await result(pages.get([key, -1]));
		if (cursor?.generation !== pageKey(history) || cursor.first !== offset + messages.length) return;
		messages.forEach((message, i) => pages.put(message, [key, offset + i]));
		pages.put({ first: offset, generation: cursor.generation }, [key, -1]);
		return offset;
	});
}

export function cachedRange(host: string, id: string, history: HistoryDelta, start: number, end: number) {
	return transact("readonly", async (_, pages): Promise<ChatMessage[] | undefined> => {
		const key = [host, id];
		const cursor = await result(pages.get([key, -1]));
		if (cursor?.generation !== pageKey(history) || cursor.first > start || end > history.start || start >= end) return;
		const messages = await result(pages.getAll(IDBKeyRange.bound([key, start], [key, end - 1])));
		if (messages.length === end - start) return messages;
	});
}
