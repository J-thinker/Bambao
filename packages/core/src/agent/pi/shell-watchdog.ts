/**
 * Probe for shell tool calls (bash / powershell) that hang and freeze the conversation.
 *
 * Every `checkMs` it looks at each running call. A call counts as alive while it keeps producing output
 * (`tool_execution_update`), e.g. a download or install that prints progress. If nothing at all changed
 * for `idleMs`, `onStuck` is called so the host can abort the turn.
 */

export const SHELL_TOOLS = new Set(["bash", "powershell"]);
/** How long a shell call may stay silent before it counts as hung. */
export const SHELL_IDLE_MS = 600_000;

/** PI's `timeout` argument is in seconds and has no default; this gives every call one no longer than the limit. */
export function limitShellTimeout(input: Record<string, unknown>, maxSeconds: number): void {
	const asked = input.timeout;
	input.timeout = typeof asked === "number" && asked > 0 ? Math.min(asked, maxSeconds) : maxSeconds;
}

export interface StuckCall {
	toolCallId: string;
	toolName: string;
	command: string;
	idleMs: number;
}

interface Running {
	toolName: string;
	command: string;
	lastChange: number;
}

export class ShellWatchdog {
	private readonly onStuck: (call: StuckCall) => void;
	private readonly checkMs: number;
	private readonly idleMs: () => number;
	private readonly running = new Map<string, Running>();
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(onStuck: (call: StuckCall) => void, checkMs = 30_000, idleMs: number | (() => number) = SHELL_IDLE_MS) {
		this.onStuck = onStuck;
		this.checkMs = checkMs;
		this.idleMs = typeof idleMs === "number" ? () => idleMs : idleMs;
	}

	start(toolCallId: string, toolName: string, args: unknown): void {
		if (!SHELL_TOOLS.has(toolName)) return;
		const command = String((args as { command?: unknown } | undefined)?.command ?? "").slice(0, 200);
		this.running.set(toolCallId, { toolName, command, lastChange: Date.now() });
		if (!this.timer) {
			this.timer = setInterval(() => this.check(), this.checkMs);
			this.timer.unref?.();
		}
	}

	/** Output arrived: the call is making progress. */
	touch(toolCallId: string): void {
		const r = this.running.get(toolCallId);
		if (r) r.lastChange = Date.now();
	}

	end(toolCallId: string): void {
		this.running.delete(toolCallId);
		if (!this.running.size) this.stop();
	}

	dispose(): void {
		this.running.clear();
		this.stop();
	}

	private stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}

	private check(): void {
		const now = Date.now();
		const idleMs = this.idleMs();
		for (const [toolCallId, r] of [...this.running]) {
			if (now - r.lastChange < idleMs) continue;
			this.running.delete(toolCallId);
			this.onStuck({ toolCallId, toolName: r.toolName, command: r.command, idleMs: now - r.lastChange });
		}
		if (!this.running.size) this.stop();
	}
}
