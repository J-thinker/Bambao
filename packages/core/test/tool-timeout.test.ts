import { describe, expect, it } from "vitest";
import { ccToolTimeoutEnv } from "../src/agent/claude-code/cc-policy.ts";
import { mcpTimeoutLines } from "../src/agent/codex/codex-policy.ts";
import { computeLaunchPolicy, diffPolicy } from "../src/agent/launch-policy.ts";
import { limitShellTimeout } from "../src/agent/pi/shell-watchdog.ts";

const policy = (toolTimeoutMinutes?: number) => computeLaunchPolicy({ autoCompaction: true, compactPercent: 80, contribution: {}, mcpServers: [], toolTimeoutMinutes });

describe("tool time limit", () => {
	it("leaves every runtime on its own limit when unset", () => {
		expect(ccToolTimeoutEnv(policy(0))).toEqual({});
		expect(mcpTimeoutLines(policy())).toEqual([]);
	});

	it("is reported as a policy change", () => {
		expect(diffPolicy(policy(), policy(30))).toEqual(["toolTimeout"]);
	});

	it("sets Claude Code's Bash limits without raising the default past 2 minutes", () => {
		expect(ccToolTimeoutEnv(policy(30))).toEqual({ BASH_MAX_TIMEOUT_MS: "1800000", BASH_DEFAULT_TIMEOUT_MS: "120000" });
		expect(ccToolTimeoutEnv(policy(1))).toEqual({ BASH_MAX_TIMEOUT_MS: "60000", BASH_DEFAULT_TIMEOUT_MS: "60000" });
	});

	it("only ever raises Codex's MCP tool limit", () => {
		expect(mcpTimeoutLines(policy(1))).toEqual(["tool_timeout_sec = 300"]);
		expect(mcpTimeoutLines(policy(30))).toEqual(["tool_timeout_sec = 1800"]);
	});

	it("caps PI's shell timeout and fills it in when the model gave none", () => {
		const run = (timeout?: number) => {
			const input: Record<string, unknown> = { command: "x", timeout };
			limitShellTimeout(input, 600);
			return input.timeout;
		};
		expect([run(), run(30), run(3600)]).toEqual([600, 30, 600]);
	});
});
