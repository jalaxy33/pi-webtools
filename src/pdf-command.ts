import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { cacheRoot, ensureDir } from "./cache.ts";

const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Runs pdf.command with a small, stable contract:
 * - {input}: the PDF file
 * - {outputDir}: an empty directory for outputs
 * - {outputFile}: the preferred Markdown output path
 * - {maxPages}: the configured page limit
 *
 * The command may print Markdown to stdout, write {outputFile}, or put .md/.txt
 * files under {outputDir}. It runs without a shell.
 */
export async function runPdfCommand(bytes: Uint8Array, config: Config, maxPages: number, signal?: AbortSignal): Promise<string> {
	const command = config.pdf.command;
	if (!command || command.length === 0) throw new Error("pdf.command is not configured");
	const base = join(cacheRoot(config), "pdf");
	await ensureDir(base);
	const dir = await mkdtemp(join(base, ".cmd-"));
	const input = join(dir, "input.pdf");
	const outputDir = join(dir, "out");
	const outputFile = join(outputDir, "output.md");
	try {
		await writeFile(input, bytes, { mode: 0o600 });
		await ensureDir(outputDir);
		const args = command.slice(1).map((arg) => substitute(arg, { input, outputDir, outputFile, maxPages }));
		const env = {
			...process.env,
			PDF_INPUT: input,
			PDF_OUTPUT_DIR: outputDir,
			PDF_OUTPUT_FILE: outputFile,
			PDF_MAX_PAGES: String(maxPages),
		};
		const timeout = AbortSignal.timeout(config.pdf.commandTimeoutSeconds * 1000);
		const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const result = await spawnCommand(command[0]!, args, outputDir, env, combined);
		if (result.signalAborted) throw new Error("pdf.command was aborted");
		if (result.code !== 0) {
			const detail = result.stderr.trim() || `exit code ${result.code ?? "unknown"}`;
			throw new Error(`pdf.command failed: ${detail.slice(0, 500)}`);
		}
		const output = await discoverOutput(result.stdout, outputFile, outputDir, config.pdf.commandOutput);
		if (!output.trim()) throw new Error("pdf.command produced no output");
		return output;
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

function substitute(value: string, vars: { input: string; outputDir: string; outputFile: string; maxPages: number }): string {
	return value
		.replaceAll("{input}", vars.input)
		.replaceAll("{outputDir}", vars.outputDir)
		.replaceAll("{outputFile}", vars.outputFile)
		.replaceAll("{maxPages}", String(vars.maxPages));
}

function spawnCommand(
	command: string,
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
	signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; stderr: string; signalAborted: boolean }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, env, windowsHide: true, signal });
		let stdout = "";
		let stderr = "";
		let stdoutBytes = 0;
		let timedOut = false;
		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBytes += chunk.byteLength;
			if (stdoutBytes <= MAX_STDOUT_BYTES) stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 4096) stderr += chunk.toString("utf8");
		});
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				reject(new Error(`pdf.command not found: ${command}`));
				return;
			}
			if (error.name === "AbortError") {
				resolve({ code: null, stdout, stderr, signalAborted: true });
				return;
			}
			reject(error);
		});
		child.once("close", (code) => {
			timedOut = signal.aborted;
			resolve({ code, stdout, stderr, signalAborted: timedOut });
		});
	});
}

async function discoverOutput(stdout: string, outputFile: string, outputDir: string, mode: Config["pdf"]["commandOutput"]): Promise<string> {
	if (mode === "stdout") return stdout;
	if (mode === "file") return readOutputFile(outputFile);
	if (mode === "dir") return readLargestOutput(outputDir);
	const file = await readOutputFile(outputFile).catch(() => "");
	if (file.trim()) return file;
	const directory = await readLargestOutput(outputDir);
	if (directory.trim()) return directory;
	return stdout;
}

async function readOutputFile(path: string): Promise<string> {
	try {
		const info = await stat(path);
		if (!info.isFile() || info.size > MAX_OUTPUT_FILE_BYTES) return "";
		return readFile(path, "utf8");
	} catch {
		return "";
	}
}

async function readLargestOutput(dir: string): Promise<string> {
	let best: { path: string; size: number } | null = null;
	await walk(dir, (path, size) => {
		if (!/\.(?:md|markdown|txt)$/i.test(path)) return;
		if (!best || size > best.size) best = { path, size };
	});
	if (!best) return "";
	const chosen = best as { path: string; size: number };
	const info = await stat(chosen.path);
	if (!info.isFile() || info.size > MAX_OUTPUT_FILE_BYTES) return "";
	return readFile(chosen.path, "utf8");
}

async function walk(dir: string, visit: (path: string, size: number) => void): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) await walk(path, visit);
		else if (entry.isFile()) {
			try {
				const info = await stat(path);
				visit(path, info.size);
			} catch {
				// Ignore a file removed while scanning.
			}
		}
	}
}
