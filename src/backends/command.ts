import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../platform/config.ts";
import type { ResolvedBackend } from "../platform/backends.ts";
import { ensureDir } from "../platform/cache.ts";
import { assertObject } from "./protocol.ts";

const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_STDERR_BYTES = 4096;

export async function runCommand(
	backend: ResolvedBackend,
	feature: "search" | "fetch" | "documents" | "repos",
	request: unknown,
	config: Config,
	timeoutSeconds: number,
	signal?: AbortSignal,
): Promise<unknown> {
	const command = backend.command;
	if (!command || command.argv.length === 0) throw new Error(`Backend ${backend.name} has no command`);
	const root = join(config.cache.dir, "commands");
	await ensureDir(root);
	const dir = await mkdtemp(join(root, "run-"));
	try {
		const envelope = {
			protocol: "pi-web-tools/1",
			feature,
			request,
		};
		const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
		const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const result = await spawnCommand(command.argv[0]!, command.argv.slice(1), dir, JSON.stringify(envelope), combined);
		if (result.aborted) {
			if (timeout.aborted && !signal?.aborted) throw new Error(`Backend ${backend.name} timed out after ${timeoutSeconds}s`);
			throw new Error("Aborted");
		}
		if (result.code !== 0) {
			const detail = result.stderr.trim() || `exit code ${result.code ?? "unknown"}`;
			throw new Error(`Backend ${backend.name} failed: ${detail.slice(0, 500)}`);
		}
		const trimmed = result.stdout.trim();
		if (!trimmed) throw new Error(`Backend ${backend.name} returned no output`);
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			throw new Error(`Backend ${backend.name} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
		}
		return assertObject(parsed, `Backend ${backend.name}`);
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

function spawnCommand(
	command: string,
	args: string[],
	cwd: string,
	input: string,
	signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string; aborted: boolean }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, env: process.env, windowsHide: true, signal });
		let stdout = "";
		let stderr = "";
		let stdoutBytes = 0;
		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBytes += chunk.byteLength;
			if (stdoutBytes <= MAX_STDOUT_BYTES) stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.toString("utf8");
		});
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				reject(new Error(`Backend command not found: ${command}`));
				return;
			}
			if (error.name === "AbortError") {
				resolve({ code: null, stdout, stderr, aborted: true });
				return;
			}
			reject(error);
		});
		child.once("close", (code) => {
			resolve({ code, stdout, stderr, aborted: signal.aborted });
		});
		if (child.stdin) {
			child.stdin.on("error", () => {});
			child.stdin.end(input);
		}
	});
}
