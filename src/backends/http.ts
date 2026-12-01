import type { Config } from "../platform/config.ts";
import type { ResolvedBackend } from "../platform/backends.ts";
import { defaultPath } from "../platform/backends.ts";
import { fetchWithTransport } from "../platform/transport.ts";
import { redact } from "../shared/text.ts";
import { assertObject } from "./protocol.ts";

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export async function runHttp(
	backend: ResolvedBackend,
	feature: "search" | "fetch" | "documents" | "repos",
	request: unknown,
	config: Config,
	timeoutSeconds: number,
	signal: AbortSignal | undefined,
	file?: { bytes: Uint8Array; filename: string; mimeType: string },
): Promise<unknown> {
	const http = backend.http;
	if (!http) throw new Error(`Backend ${backend.name} has no http settings`);
	const url = backendUrl(backend, feature);
	const headers: Record<string, string> = {
		"Accept": "application/json",
		...http.headers,
	};
	if (http.auth) {
		if (!backend.apiKey) throw new Error(`Backend ${backend.name} needs apiKey for http.auth`);
		headers[http.auth.header] = http.auth.value.replaceAll("{{apiKey}}", backend.apiKey);
	} else if (backend.apiKey) {
		headers["Authorization"] = `Bearer ${backend.apiKey}`;
	}
	const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

	let body: Uint8Array | string;
	if (feature === "documents" && file) {
		const form = new FormData();
		form.append("protocol", "pi-web-tools/1");
		form.append("feature", "documents");
		form.append("output", String((request as { output?: string }).output ?? "text"));
		const maxPages = (request as { maxPages?: number }).maxPages;
		if (maxPages !== undefined) form.append("maxPages", String(maxPages));
		form.append("file", new Blob([file.bytes], { type: file.mimeType }), file.filename);
		const encoded = new Request("http://localhost", { method: "POST", body: form });
		const contentType = encoded.headers.get("content-type");
		if (!contentType) throw new Error(`Backend ${backend.name} could not build a multipart request`);
		headers["Content-Type"] = contentType;
		body = new Uint8Array(await encoded.arrayBuffer());
	} else {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify({ protocol: "pi-web-tools/1", feature, request });
	}

	let response: Response;
	try {
		response = await fetchWithTransport(url, { method: "POST", headers, body, signal: combined }, config);
	} catch (error) {
		if (timeout.aborted && !signal?.aborted) throw new Error(`Backend ${backend.name} timed out after ${timeoutSeconds}s`);
		if (signal?.aborted) throw new Error("Aborted");
		throw new Error(`Backend ${backend.name}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const raw = await readLimited(response);
	if (!response.ok) {
		throw new Error(`Backend ${backend.name} error ${response.status}: ${redact(raw.slice(0, 300), backend.apiKey)}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.trim());
	} catch (error) {
		throw new Error(`Backend ${backend.name} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	return assertObject(parsed, `Backend ${backend.name}`);
}

function backendUrl(backend: ResolvedBackend, feature: "search" | "fetch" | "documents" | "repos"): URL {
	if (!backend.baseUrl) throw new Error(`Backend ${backend.name} needs baseUrl`);
	const path = backend.http?.paths?.[feature] ?? defaultPath(feature);
	let url: URL;
	try {
		url = new URL(`${backend.baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
	} catch {
		throw new Error(`Backend ${backend.name} has an invalid URL`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Backend ${backend.name} must use http or https`);
	if (url.protocol === "http:" && !isLoopback(url.hostname)) throw new Error(`Backend ${backend.name} must use HTTPS outside loopback`);
	if (url.username || url.password) throw new Error(`Backend ${backend.name} URL must not contain credentials`);
	return url;
}

function isLoopback(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return host === "localhost" || host === "::1" || host === "127.0.0.1" || host.startsWith("127.");
}

async function readLimited(response: Response): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_RESPONSE_BYTES) {
			await reader.cancel().catch(() => {});
			throw new Error(`Backend response is larger than ${Math.round(MAX_RESPONSE_BYTES / 1024 / 1024)}MB`);
		}
		chunks.push(value);
	}
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(merged);
}
