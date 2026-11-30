import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";
import type { Config } from "./config.ts";

export type ProxyDecision = {
	proxy: string | null;
	source: "config" | "env" | "none";
};

const PROXY_PROTOCOLS = new Set(["http:", "https:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);
const dispatchers = new Map<string, Dispatcher>();

export function resolveProxy(url: URL, config: Config): ProxyDecision {
	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (isAlwaysBypassed(hostname)) return { proxy: null, source: "none" };
	if (noProxyMatches(hostname, url.port, config)) return { proxy: null, source: "none" };

	if (config.network.proxy !== undefined) {
		if (config.network.proxy === "") return { proxy: null, source: "none" };
		return { proxy: normalizeProxy(config.network.proxy), source: "config" };
	}

	const envProxy = envProxyFor(url);
	return envProxy
		? { proxy: normalizeProxy(envProxy), source: "env" }
		: { proxy: null, source: "none" };
}

export function shouldUseCurl(proxy: string | null, config: Config): boolean {
	if (config.network.transport === "curl") return true;
	if (config.network.transport === "undici") return false;
	if (proxy) {
		try {
			const protocol = new URL(proxy).protocol;
			if (protocol.startsWith("socks")) return true;
		} catch {
			// A malformed proxy is reported by the fetch path.
		}
	}
	return config.network.curl[0] !== "curl";
}

export async function fetchWithTransport(
	input: string | URL,
	init: RequestInit,
	config: Config,
	options: { maxBytes?: number } = {},
): Promise<Response> {
	const url = input instanceof URL ? input : new URL(input);
	const decision = resolveProxy(url, config);
	const proxy = decision.proxy;

	if (shouldUseCurl(proxy, config)) {
		return curlFetch(url, init, {
			command: config.network.curl,
			proxy,
			maxBytes: options.maxBytes,
			tmpRoot: join(config.cache.dir, "curl"),
		});
	}

	let dispatcher: Dispatcher | undefined;
	if (proxy) {
		const protocol = new URL(proxy).protocol;
		if (protocol.startsWith("socks")) {
			throw new Error(`SOCKS proxies need network.transport "curl": ${redactProxy(proxy)}`);
		}
		dispatcher = dispatcherFor(proxy, () => new ProxyAgent({ uri: proxy }));
	}

	try {
		return await undiciFetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) } as Parameters<typeof undiciFetch>[1]) as unknown as Response;
	} catch (error) {
		if (!proxy) throw error;
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(message.split(proxy).join(redactProxy(proxy)));
	}
}

function dispatcherFor(proxy: string, create: () => Dispatcher): Dispatcher {
	const existing = dispatchers.get(proxy);
	if (existing) return existing;
	const created = create();
	dispatchers.set(proxy, created);
	return created;
}

function normalizeProxy(value: string): string {
	try {
		const url = new URL(value.trim());
		if (!PROXY_PROTOCOLS.has(url.protocol) || !url.hostname) {
			throw new Error(`unsupported proxy URL: ${value}`);
		}
		url.hash = "";
		url.search = "";
		return url.toString();
	} catch (error) {
		throw new Error(`Invalid proxy URL ${JSON.stringify(value)}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function envProxyFor(url: URL): string | null {
	const names = url.protocol === "https:"
		? ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
		: ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
	for (const name of names) {
		const value = process.env[name]?.trim();
		if (value && validProxy(value)) return value;
	}
	return null;
}

function validProxy(value: string): boolean {
	try {
		const url = new URL(value);
		return PROXY_PROTOCOLS.has(url.protocol) && Boolean(url.hostname);
	} catch {
		return false;
	}
}

function isAlwaysBypassed(hostname: string): boolean {
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	if (hostname === "127.0.0.1" || hostname === "::1") return true;
	if (hostname === "metadata.google.internal" || hostname === "169.254.169.254") return true;
	const gce = process.env.GCE_METADATA_HOST?.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
	return Boolean(gce && hostnameMatches(hostname, gce));
}

function noProxyMatches(hostname: string, port: string, config: Config): boolean {
	const entries = [
		...config.network.noProxy,
		...(process.env.NO_PROXY ?? process.env.no_proxy ?? "").split(","),
	];
	return entries.some((entry) => entry.trim() && noProxyEntryMatches(hostname, port, entry.trim()));
}

function noProxyEntryMatches(hostname: string, port: string, entry: string): boolean {
	if (entry === "*") return true;
	let host = entry;
	let entryPort = "";
	if (host.startsWith("[")) {
		const close = host.indexOf("]");
		if (close > 0) {
			entryPort = host.slice(close + 1).replace(/^:/, "");
			host = host.slice(0, close + 1);
		}
	} else {
		const colon = host.lastIndexOf(":");
		if (colon > -1 && /^\d+$/.test(host.slice(colon + 1))) {
			entryPort = host.slice(colon + 1);
			host = host.slice(0, colon);
		}
	}
	host = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/^\./, "");
	if (!host) return false;
	if (entryPort && entryPort !== port) return false;
	return hostnameMatches(hostname, host);
}

function hostnameMatches(hostname: string, entry: string): boolean {
	return hostname === entry || hostname.endsWith(`.${entry}`);
}

async function curlFetch(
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

function redactProxy(value: string): string {
	try {
		const url = new URL(value);
		if (url.username) url.username = "redacted";
		if (url.password) url.password = "redacted";
		return url.toString();
	} catch {
		return value;
	}
}
