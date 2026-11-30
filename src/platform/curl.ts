import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactProxy } from "./proxy.ts";

export async function curlFetch(
	url: URL,
	init: RequestInit,
	options: { command: string[]; proxy: string | null; maxBytes?: number; tmpRoot: string },
): Promise<Response> {
	const command = options.command[0];
	if (!command) throw new Error("network.curl must name a command");
	const method = (init.method ?? "GET").toUpperCase();
	const headers = new Headers(init.headers);
	await mkdir(options.tmpRoot, { recursive: true, mode: 0o700 });
	const dir = await mkdtemp(join(options.tmpRoot, "run-"));
	const headerFile = join(dir, "headers");
	const bodyFile = join(dir, "body");
	const requestBodyFile = join(dir, "request-body");
	const requestHeadersFile = join(dir, "request-headers");

	const args = [
		"--silent",
		"--show-error",
		"--compressed",
		"--no-location",
		"--globoff",
		"--connect-timeout", "20",
		"-x", options.proxy ?? "",
		...(options.proxy ? ["--noproxy", ""] : []),
		"-D", headerFile,
		"--output", bodyFile,
		"--write-out", "%{json}",
	];
	if (method === "HEAD") args.push("--head");
	else if (method !== "GET") args.push("-X", method);
	if (options.maxBytes !== undefined) args.push("--max-filesize", String(options.maxBytes));
	const headerLines = [...headers.entries()]
		.filter(([, value]) => value !== "")
		.map(([name, value]) => `${name}: ${value}`);
	if (init.body === undefined || init.body === null) {
		if ((method === "POST" || method === "PUT") && !headers.has("content-length")) headerLines.push("Content-Length: 0");
	}
	if (headerLines.length > 0) {
		await writeFile(requestHeadersFile, `${headerLines.join("\n")}\n`, { mode: 0o600 });
		args.push("-H", `@${requestHeadersFile}`);
	}
	if (init.body !== undefined && init.body !== null) {
		const buffer = bodyBuffer(init.body);
		await writeFile(requestBodyFile, buffer, { mode: 0o600 });
		args.push("--data-binary", `@${requestBodyFile}`);
		if (method === "GET") args.unshift("-X", "GET");
	}
	args.push(url.toString());

	let stdout = "";
	try {
		stdout = await new Promise<string>((resolve, reject) => {
			const signal = init.signal ?? null;
			if (signal?.aborted) {
				reject(new DOMException("The operation was aborted.", "AbortError"));
				return;
			}
			const child = spawn(command, [...options.command.slice(1), ...args], { windowsHide: true });
			let out = "";
			let stderr = "";
			const onAbort = () => { try { child.kill(); } catch {} };
			signal?.addEventListener("abort", onAbort, { once: true });
			child.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
			child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString("utf8"); });
			child.once("error", (error: NodeJS.ErrnoException) => {
				signal?.removeEventListener("abort", onAbort);
				reject(new Error(error.code === "ENOENT"
					? `network.curl command not found: ${command}`
					: `${command} failed to start: ${error.message}`));
			});
			child.once("close", (code) => {
				signal?.removeEventListener("abort", onAbort);
				if (signal?.aborted) return reject(new DOMException("The operation was aborted.", "AbortError"));
				if (code === 63 && options.maxBytes !== undefined) {
					return reject(new Error(`Response too large (over ${Math.round(options.maxBytes / 1024 / 1024)}MB)`));
				}
				if (code !== 0) {
					const safeStderr = options.proxy ? stderr.split(options.proxy).join(redactProxy(options.proxy)) : stderr;
					return reject(new Error(`${command} exited with code ${code ?? "unknown"}${options.proxy ? ` via ${redactProxy(options.proxy)}` : ""}${safeStderr.trim() ? `: ${safeStderr.trim()}` : ""}`));
				}
				resolve(out);
			});
		});
	} catch (error) {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}

	let dump = "";
	let body = Buffer.alloc(0);
	try {
		[dump, body] = await Promise.all([readFile(headerFile, "utf8"), readFile(bodyFile)]);
	} catch {
		// HEAD and empty responses may not create both files.
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}

	const parsed = parseHeaderDump(dump, method === "HEAD");
	if (parsed.status === 0) throw new Error(`${command} returned no HTTP status for ${url.toString()}`);
	const response = new Response(parsed.status === 204 || parsed.status === 205 || parsed.status === 304 || method === "HEAD" ? null : new Uint8Array(body), {
		status: parsed.status,
		statusText: parsed.statusText || undefined,
		headers: new Headers(parsed.headers),
	});
	Object.defineProperty(response, "url", { value: url.toString(), configurable: true });
	return response;
}

function bodyBuffer(body: RequestInit["body"]): Buffer {
	if (typeof body === "string") return Buffer.from(body, "utf8");
	if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
	if (body instanceof ArrayBuffer) return Buffer.from(body);
	if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
	throw new Error(`Unsupported request body type for curl: ${typeof body}`);
}

function parseHeaderDump(dump: string, keepLengthHeaders: boolean): { status: number; statusText: string; headers: Array<[string, string]> } {
	const blocks = dump.split(/\r?\n\r?\n/).filter((block) => /^HTTP\/[\d.]+\s+\d{3}/.test(block.trim()));
	const block = (blocks.at(-1) ?? "").trim();
	const lines = block.split(/\r?\n/);
	let status = 0;
	let statusText = "";
	const headers: Array<[string, string]> = [];
	for (const line of lines) {
		const match = /^HTTP\/[\d.]+\s+(\d{3})(?:\s+(.*))?$/.exec(line.trim());
		if (match) {
			status = Number(match[1]);
			statusText = match[2] ?? "";
			headers.length = 0;
			continue;
		}
		const separator = line.indexOf(":");
		if (separator <= 0) continue;
		const name = line.slice(0, separator).trim();
		if (!keepLengthHeaders && (name.toLowerCase() === "content-encoding" || name.toLowerCase() === "content-length")) continue;
		headers.push([name, line.slice(separator + 1).trim()]);
	}
	return { status, statusText, headers };
}
