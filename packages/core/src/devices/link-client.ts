// The standing connection to the Center's device link (/api/v1/devices/link, docs/own-device-models-phase1.md §1):
// signs in with the device key, keeps the account's device list (welcome + presence), answers pings, carries the
// opaque relay frames, and reconnects with backoff. It never connects while signed out; after the Center refused the
// device it only tries every few minutes, with a fresh token.
import { linkPayload, signBytes, type DeviceKey } from "../center-device-key.ts";
import type { SocketFactory, SocketLike } from "../agent/remote/link.ts";

export type { SocketFactory, SocketLike };

export interface LinkCredentials {
	url: string;
	token: string;
	sid: string;
	key: DeviceKey;
}

/** One device of the account as the Center lists it (its `DeviceView`). Fields this client does not use are kept as sent. */
export interface CenterDevice {
	id: string;
	name: string | null;
	clientName?: string;
	platform?: string;
	appVersion?: string | null;
	lastSeenAt?: string;
	/** SPKI DER, base64url; null for a session signed in before device keys. */
	publicKey: string | null;
	/** sha256 of the public key, first 8 hex characters. */
	deviceKey?: string | null;
	online: boolean;
	open: boolean;
	revoked?: boolean;
}

export type CenterFrame =
	| { t: "welcome"; self: string; devices: CenterDevice[] }
	| { t: "presence"; device: CenterDevice }
	| { t: "relay"; from: string; data: string }
	| { t: "undeliverable"; to: string; reason: "offline" | "unknown" | string }
	| { t: "ping" }
	| { t: "error"; code: string };

/** Close codes the Center uses (§1). */
export const CLOSE_HELLO_TIMEOUT = 4000;
export const CLOSE_UNAUTHORIZED = 4001;
export const CLOSE_KEY_REQUIRED = 4003;
export const CLOSE_REPLACED = 4009;

export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
export const IDLE_MS = 60_000;
/** After a refusal (4001/4003) the link tries again this often (a token that expired in sleep, a clock that was off). */
export const REFUSED_RETRY_MS = 5 * 60_000;

/** The server pings every 25 s: a link silent for longer than this is suspect when someone needs it. */
export const STALE_MS = 35_000;
/** Someone waiting for the link cuts the backoff short, but no more often than this. */
export const WAKE_MIN_MS = 3_000;

export interface DeviceLinkOptions {
	/** `fresh` after a refusal: the access token is not to be trusted, get a new one. */
	credentials: (fresh?: boolean) => Promise<LinkCredentials | undefined>;
	/** This device's name as shown to the others (1-64 characters). */
	name: () => string;
	appVersion: string;
	open: () => boolean;
	factory?: SocketFactory;
	/** Connection state or the device list changed. */
	onChange?: () => void;
	/** A device's presence changed (the table is already updated). */
	onPresence?: (device: CenterDevice) => void;
	onRelay?: (from: string, data: string) => void;
	onUndeliverable?: (to: string, reason: string) => void;
	/** Lost the connection (the table keeps the last known devices). */
	onDisconnect?: () => void;
	backoffMinMs?: number;
	backoffMaxMs?: number;
	idleMs?: number;
	log?: (msg: string) => void;
}

const defaultFactory: SocketFactory = (url) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(url);

const clampName = (name: string): string => (name.trim() || "Bambao").slice(0, 64);

function parseFrame(data: unknown): CenterFrame | undefined {
	try {
		const f = JSON.parse(String(data)) as { t?: unknown };
		return f && typeof f === "object" && typeof f.t === "string" ? (f as CenterFrame) : undefined;
	} catch {
		return undefined;
	}
}

const isDevice = (d: unknown): d is CenterDevice => Boolean(d && typeof d === "object" && typeof (d as { id?: unknown }).id === "string");

export class DeviceLinkClient {
	private readonly opts: DeviceLinkOptions;
	private readonly factory: SocketFactory;
	private socket: SocketLike | undefined;
	private running = false;
	/** The Center refused this device (4001/4003); only the slow retry runs until a welcome or a login change. */
	private refused = false;
	/** The next credentials must carry a newly issued token. */
	private staleToken = false;
	/** Epoch ms of the last connect attempt, and of the last frame heard. */
	private triedAt = 0;
	private heardAt = 0;
	private refusedTimer: ReturnType<typeof setTimeout> | undefined;
	/** Set by stop(): a later login change must not bring the link back. start() clears it. */
	private disposed = false;
	private attempt = 0;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	/** Bumped on every (re)start so a stale credentials lookup is ignored. */
	private generation = 0;
	private table = new Map<string, CenterDevice>();
	private selfId: string | undefined;
	private welcomed = false;

	constructor(opts: DeviceLinkOptions) {
		this.opts = opts;
		this.factory = opts.factory ?? defaultFactory;
	}

	get connected(): boolean {
		return this.welcomed;
	}

	get self(): string | undefined {
		return this.selfId;
	}

	/** The account's devices as last seen (this device included). */
	devices(): CenterDevice[] {
		return [...this.table.values()];
	}

	device(id: string): CenterDevice | undefined {
		return this.table.get(id);
	}

	/** Starts (or keeps) the connection. Does nothing while signed out. */
	start(): void {
		this.disposed = false;
		if (this.running) return;
		this.running = true;
		void this.connect();
	}

	/** Closes the link for good: login changes are ignored until start() is called again. */
	stop(): void {
		this.disposed = true;
		this.reset();
	}

	private reset(): void {
		this.running = false;
		this.generation++;
		this.clearTimers();
		this.dropSocket();
		const had = this.welcomed || this.table.size > 0;
		this.welcomed = false;
		this.table = new Map();
		this.selfId = undefined;
		if (had) this.opts.onChange?.();
	}

	/** Signed in, out or as someone else: forget everything and try again from scratch. */
	authChanged(): void {
		if (this.disposed) return;
		this.refused = false;
		this.staleToken = false;
		this.attempt = 0;
		this.reset();
		this.running = true;
		void this.connect();
	}

	/** Someone needs the link now: reconnect without sitting out the backoff, and replace a link that went quiet. */
	wake(): void {
		if (!this.running || this.refused) return;
		if (this.welcomed) {
			if (Date.now() - this.heardAt <= STALE_MS) return;
			this.attempt = 0;
			this.dropSocket();
			this.lost(undefined);
		}
		if (!this.retryTimer || Date.now() - this.triedAt < WAKE_MIN_MS) return;
		clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		void this.connect();
	}

	sendState(open: boolean): void {
		this.send({ t: "state", open });
	}

	/** Hands `data` to the Center for device `to`; false when there is no connection. */
	relay(to: string, data: string): boolean {
		if (!this.welcomed) return false;
		return this.send({ t: "relay", to, data });
	}

	private send(frame: Record<string, unknown>): boolean {
		const ws = this.socket;
		if (!ws) return false;
		try {
			ws.send(JSON.stringify(frame));
			return true;
		} catch {
			return false;
		}
	}

	private async connect(): Promise<void> {
		if (!this.running || this.refused) return;
		const gen = ++this.generation;
		this.triedAt = Date.now();
		let creds: LinkCredentials | undefined;
		try {
			creds = await this.opts.credentials(this.staleToken);
			this.staleToken = false;
		} catch {
			// The Center could not be reached to refresh the token: try again later.
			if (gen === this.generation) this.scheduleRetry();
			return;
		}
		if (gen !== this.generation || !this.running) return;
		// Signed out, or a login without a device key: wait for authChanged.
		if (!creds) return;
		let ws: SocketLike;
		try {
			ws = this.factory(creds.url);
		} catch {
			this.scheduleRetry();
			return;
		}
		this.socket = ws;
		// A connect that never opens nor fails (a black-holed Center) is given up after the same idle minute.
		this.touch();
		const c = creds;
		ws.onerror = () => undefined;
		ws.onopen = () => {
			if (this.socket !== ws) return;
			const ts = Math.floor(Date.now() / 1000);
			this.send({ t: "hello", token: c.token, ts, sig: signBytes(c.key, linkPayload(c.sid, ts)), name: clampName(this.opts.name()), appVersion: this.opts.appVersion, open: this.opts.open() });
			this.touch();
		};
		ws.onmessage = (ev) => {
			if (this.socket !== ws) return;
			this.touch();
			this.heardAt = Date.now();
			const frame = parseFrame(ev.data);
			if (frame) this.handle(frame);
		};
		ws.onclose = (ev) => {
			if (this.socket !== ws) return;
			this.lost(ev?.code);
		};
	}

	private handle(frame: CenterFrame): void {
		switch (frame.t) {
			case "welcome": {
				this.selfId = typeof frame.self === "string" ? frame.self : undefined;
				this.table = new Map((Array.isArray(frame.devices) ? frame.devices : []).filter(isDevice).map((d) => [d.id, d]));
				this.welcomed = true;
				this.attempt = 0;
				this.opts.onChange?.();
				return;
			}
			case "presence": {
				const d = frame.device;
				if (!isDevice(d)) return;
				if (d.revoked) this.table.delete(d.id);
				else this.table.set(d.id, d);
				this.opts.onPresence?.(d);
				this.opts.onChange?.();
				return;
			}
			case "relay":
				if (typeof frame.from === "string" && typeof frame.data === "string") this.opts.onRelay?.(frame.from, frame.data);
				return;
			case "undeliverable":
				if (typeof frame.to === "string") this.opts.onUndeliverable?.(frame.to, String(frame.reason));
				return;
			case "ping":
				this.send({ t: "pong" });
				return;
			case "error":
				this.opts.log?.(`[devices] center link error: ${String(frame.code)}`);
				return;
		}
	}

	/** Any frame proves the link alive; a minute of silence means it is dead even if no close arrived. */
	private touch(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => {
			if (!this.socket) return;
			this.dropSocket();
			this.lost(undefined);
		}, this.opts.idleMs ?? IDLE_MS);
		this.idleTimer.unref?.();
	}

	private lost(code: number | undefined): void {
		this.socket = undefined;
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		const was = this.welcomed;
		this.welcomed = false;
		// The others' presence is unknown until the next welcome.
		this.table = new Map([...this.table].map(([id, d]) => [id, id === this.selfId ? d : { ...d, online: false }]));
		if (was) {
			this.opts.onDisconnect?.();
			this.opts.onChange?.();
		}
		if (code === CLOSE_UNAUTHORIZED || code === CLOSE_KEY_REQUIRED) {
			this.refused = true;
			this.staleToken = true;
			this.opts.log?.(`[devices] center refused the device link (${code}); trying again in ${REFUSED_RETRY_MS / 60_000} minutes`);
			this.refusedTimer = setTimeout(() => {
				this.refusedTimer = undefined;
				if (!this.running) return;
				this.refused = false;
				void this.connect();
			}, REFUSED_RETRY_MS);
			this.refusedTimer.unref?.();
			return;
		}
		// Another copy of this login took the link over: back off fully instead of fighting it for the slot.
		if (code === CLOSE_REPLACED) this.attempt = Math.max(this.attempt, 16);
		this.scheduleRetry();
	}

	private scheduleRetry(): void {
		if (!this.running || this.refused || this.retryTimer) return;
		const min = this.opts.backoffMinMs ?? BACKOFF_MIN_MS;
		const max = this.opts.backoffMaxMs ?? BACKOFF_MAX_MS;
		const delay = Math.min(max, min * 2 ** Math.min(this.attempt, 16));
		this.attempt++;
		this.retryTimer = setTimeout(() => {
			this.retryTimer = undefined;
			void this.connect();
		}, delay);
		this.retryTimer.unref?.();
	}

	private clearTimers(): void {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		if (this.idleTimer) clearTimeout(this.idleTimer);
		if (this.refusedTimer) clearTimeout(this.refusedTimer);
		this.retryTimer = undefined;
		this.idleTimer = undefined;
		this.refusedTimer = undefined;
	}

	private dropSocket(): void {
		const ws = this.socket;
		this.socket = undefined;
		if (!ws) return;
		ws.onclose = null;
		ws.onmessage = null;
		ws.onopen = null;
		try {
			ws.close();
		} catch {
			/* already closed */
		}
	}
}
