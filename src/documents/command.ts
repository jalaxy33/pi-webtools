import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Config } from "../platform/config.ts";
import { cacheRoot, ensureDir } from "../platform/cache.ts";
import type { DocumentInput } from "./types.ts";

const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Runs documents.command with a small, stable contract:
 * - {input}: the downloaded file
 * - {filename}: its original filename
 * - {mime}: its content type
 * - {outputDir}: an empty directory for outputs
 * - {outputFile}: the preferred Markdown output path
 * - {maxPages}: the configured page limit
 *
 * The command may print Markdown to stdout, write {outputFile}, or put .md/.txt
 * files under {outputDir}. It runs without a shell.
 */
export async function runDocumentCommand(input: DocumentInput, config: Config, signal?: AbortSignal): Promise<string> {
	const command = config.documents.command;
	if (!command || command.length === 0) throw new Error("documents.command is not configured");
	const base = join(cacheRoot(config), "documents");
	await ensureDir(base);
	const dir = await mkdtemp(join(base, ".cmd-"));
	const extension = safeExtension(input.filename, input.mimeType);
	const inputPath = join(dir, `input${extension}`);
	const outputDir = join(dir, "out");
	const outputFile = join(outputDir, "output.md");
	try {
		await writeFile(inputPath, input.bytes, { mode: 0o600 });
		await ensureDir(outputDir);
		const vars = {
			input: inputPath,
			filename: input.filename,
			mime: input.mimeType,
			outputDir,
			outputFile,
			maxPages: config.documents.maxPages,
		};
		const args = command.slice(1).map((arg) => substitute(arg, vars));
		const env = {
			...process.env,
			DOCUMENT_INPUT: inputPath,
			DOCUMENT_FILENAME: input.filename,
			DOCUMENT_MIME: input.mimeType,
			DOCUMENT_OUTPUT_DIR: outputDir,
			DOCUMENT_OUTPUT_FILE: outputFile,
			DOCUMENT_MAX_PAGES: String(config.documents.maxPages),
			// Keep the old names so existing wrapper scripts still work.
			PDF_INPUT: inputPath,
			PDF_OUTPUT_DIR: outputDir,
			PDF_OUTPUT_FILE: outputFile,
			PDF_MAX_PAGES: String(config.documents.maxPages),
		};
		const timeout = AbortSignal.timeout(config.documents.commandTimeoutSeconds * 1000);
		const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const result = await spawnCommand(command[0]!, args, outputDir, env, combined);
		if (result.signalAborted) {
			if (timeout.aborted && !signal?.aborted) throw new Error(`documents.command timed out after ${config.documents.commandTimeoutSeconds}s`);
			throw new Error("documents.command was aborted");
		}
		if (result.code !== 0) {
			const detail = result.stderr.trim() || `exit code ${result.code ?? "unknown"}`;
			throw new Error(`documents.command failed: ${detail.slice(0, 500)}`);
		}
		const output = await discoverOutput(result.stdout, outputFile, outputDir, config.documents.commandOutput);
		if (!output.trim()) throw new Error("documents.command produced no output");
		return output;
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
}

function substitute(value: string, vars: { input: string; filename: string; mime: string; outputDir: string; outputFile: string; maxPages: number }): string {
	return value
		.replaceAll("{input}", vars.input)
		.replaceAll("{filename}", vars.filename)
		.replaceAll("{mime}", vars.mime)
		.replaceAll("{outputDir}", vars.outputDir)
		.replaceAll("{outputFile}", vars.outputFile)
		.replaceAll("{maxPages}", String(vars.maxPages));
}

function safeExtension(filename: string, mimeType: string): string {
	const extension = extname(filename).toLowerCase();
	if (/^\.[a-z0-9]{1,8}$/.test(extension)) return extension;
	if (mimeType === "application/pdf") return ".pdf";
	if (mimeType === "application/msword") return ".doc";
	if (mimeType.includes("wordprocessingml")) return ".docx";
	if (mimeType === "application/vnd.ms-powerpoint") return ".ppt";
	if (mimeType.includes("presentationml")) return ".pptx";
	if (mimeType === "application/vnd.ms-excel") return ".xls";
	if (mimeType.includes("spreadsheetml")) return ".xlsx";
	if (mimeType === "application/epub+zip") return ".epub";
	if (mimeType === "application/x-mobipocket-ebook" || mimeType === "application/x-mobipocket") return ".mobi";
	if (mimeType.startsWith("image/")) return `.${mimeType.split("/")[1]!.replace("jpeg", "jpg")}`;
	return ".bin";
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
		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBytes += chunk.byteLength;
			if (stdoutBytes <= MAX_STDOUT_BYTES) stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 4096) stderr += chunk.toString("utf8");
		});
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				reject(new Error(`documents.command not found: ${command}`));
				return;
			}
			if (error.name === "AbortError") {
				resolve({ code: null, stdout, stderr, signalAborted: true });
				return;
			}
			reject(error);
		});
		child.once("close", (code) => {
			resolve({ code, stdout, stderr, signalAborted: signal.aborted });
		});
	});
}

async function discoverOutput(stdout: string, outputFile: string, outputDir: string, mode: Config["documents"]["commandOutput"]): Promise<string> {
	if (mode === "stdout") return stdout;
	if (mode === "file") return readOutputFile(outputFile);
	if (mode === "dir") return readLargestOutput(outputDir);
	const file = await readOutputFile(outputFile);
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
		if (!/\.(?:md|markdown|txt|csv|tsv)$/i.test(path)) return;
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
