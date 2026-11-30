import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import type { Config } from "./config.ts";
import { fetchWithTransport, resolveProxy } from "./transport.ts";

export type FetchedResponse = {
	url: string;
	status: number;
	headers: Headers;
	contentType: string;
	mimeType: string;
	text: string;
	bytes: Uint8Array;
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

export async function fetchRemote(
	rawUrl: string,
	config: Config,
	options: {
		signal?: AbortSignal;
		headers?: Record<string, string>;
		method?: string;
		body?: string | Uint8Array;
		maxBytes?: number;
		sameOrigin?: boolean;
	} = {},
): Promise<FetchedResponse> {
	const maxBytes = options.maxBytes ?? config.fetch.maxBytes;
	const timeoutMs = config.fetch.timeoutSeconds * 1000;
	const timeout = AbortSignal.timeout(timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

	let url = new URL(rawUrl);
	const originalOrigin = url.origin;
	let method = options.method ?? "GET";
	let body = options.body;

	for (let redirects = 0; ; redirects++) {
		await assertUrlAllowed(url, config);
		let response: Response;
		try {
			response = await fetchWithTransport(url, {
				method,
				body,
				redirect: "manual",
				signal,
				headers: {
					"User-Agent": config.fetch.userAgent,
					"Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5",
					"Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7",
					...(method === "GET" || method === "HEAD" ? { "Cache-Control": "no-cache" } : {}),
					...options.headers,
				},
			}, config, { maxBytes });
		} catch (error) {
			if (timeout.aborted) throw new Error(`Request timed out after ${config.fetch.timeoutSeconds}s`);
			throw new Error(describeFetchError(error));
		}

		const location = response.headers.get("location");
		if (REDIRECT_STATUSES.has(response.status) && location) {
			if (redirects >= MAX_REDIRECTS) throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
			const next = new URL(location, url);
			if (options.sameOrigin && next.origin !== originalOrigin) {
				throw new Error(`Refused cross-origin redirect: ${originalOrigin} -> ${next.origin}`);
			}
			if (response.status === 303) {
				method = "GET";
				body = undefined;
			}
			url = next;
			continue;
		}

		const bytes = await readBodyLimited(response, maxBytes);
		const contentType = response.headers.get("content-type") ?? "";
		const mimeType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
		return {
			url: url.href,
			status: response.status,
			headers: response.headers,
			contentType,
			mimeType,
			text: decodeBody(bytes, contentType),
			bytes,
		};
	}
}

export async function assertUrlAllowed(url: URL, config: Config): Promise<void> {
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Unsupported URL scheme: ${url.protocol}`);
	}
	const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!hostname) throw new Error("URL has no hostname");
	const proxy = resolveProxy(url, config).proxy;
	if (config.ssrf.trustProxyDns && proxy && !ipaddr.isValid(hostname)) return;
	const addresses = await resolveHost(hostname);
	const allowRanges = parseAllowRanges(config.ssrf.allowRanges);
	for (const address of addresses) {
		const normalized = normalizeAddress(address);
		if (normalized.range() === "unicast") continue;
		if (allowRanges.some(([prefix, bits]) => normalized.kind() === prefix.kind() && normalized.match(prefix, bits))) continue;
		throw new Error(`Refusing to fetch a non-public address: ${hostname} resolves to ${normalized.toString()}`);
	}
}

const NON_PUBLIC_FOR_HOSTED = new Set([
	"private",
	"loopback",
	"linkLocal",
	"uniqueLocal",
	"carrierGradeNat",
	"unspecified",
	"multicast",
	"broadcast",
	"as112",
	"as112v6",
]);

// A host that a hosted reader may fetch. Addresses in ssrf.allowRanges count as
// public only when they are not ordinary LAN ranges, so a fake-IP proxy range works
// without sending private addresses to a third party.
export async function isPublicHost(hostname: string, config: Config): Promise<boolean> {
	try {
		const addresses = await resolveHost(hostname.replace(/\.$/, ""));
		const allowRanges = parseAllowRanges(config.ssrf.allowRanges);
		return addresses.every((address) => {
			const normalized = normalizeAddress(address);
			if (normalized.range() === "unicast") return true;
			if (NON_PUBLIC_FOR_HOSTED.has(normalized.range())) return false;
			return allowRanges.some(([prefix, bits]) => normalized.kind() === prefix.kind() && normalized.match(prefix, bits));
		});
	} catch {
		return false;
	}
}

export function isTextContentType(mimeType: string): boolean {
	return mimeType.startsWith("text/") ||
		mimeType === "application/json" ||
		mimeType.endsWith("+json") ||
		mimeType === "application/xml" ||
		mimeType.endsWith("+xml") ||
		mimeType === "application/javascript" ||
		mimeType === "application/x-javascript" ||
		mimeType === "application/yaml" ||
		mimeType === "application/x-yaml" ||
		mimeType === "application/toml" ||
		mimeType === "application/x-httpd-php";
}

export function isHtmlContentType(mimeType: string): boolean {
	return mimeType === "text/html" || mimeType === "application/xhtml+xml";
}

export function isImageContentType(mimeType: string): boolean {
	return mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/gif" || mimeType === "image/webp";
}

export function isPdfResponse(url: string, contentType: string, mimeType: string): boolean {
	if (mimeType === "application/pdf") return true;
	return /\.pdf(?:$|[?#])/i.test(url) && !contentType.includes("text/");
}

export function isPdfBytes(bytes: Uint8Array): boolean {
	return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

export function imageExtension(mimeType: string): string {
	if (mimeType === "image/jpeg") return "jpg";
	if (mimeType === "image/gif") return "gif";
	if (mimeType === "image/webp") return "webp";
	return "png";
}

async function resolveHost(hostname: string): Promise<Array<ipaddr.IPv4 | ipaddr.IPv6>> {
	if (ipaddr.isValid(hostname)) return [ipaddr.parse(hostname)];
	let addresses;
	try {
		addresses = await lookup(hostname, { all: true, verbatim: true });
	} catch (error) {
		throw new Error(`Could not resolve ${hostname}: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (addresses.length === 0) throw new Error(`Could not resolve ${hostname}`);
	return addresses.map((entry) => ipaddr.parse(entry.address));
}

function normalizeAddress(address: ipaddr.IPv4 | ipaddr.IPv6): ipaddr.IPv4 | ipaddr.IPv6 {
	if (address.kind() === "ipv6" && (address as ipaddr.IPv6).isIPv4MappedAddress()) {
		return (address as ipaddr.IPv6).toIPv4Address();
	}
	return address;
}

function parseAllowRanges(values: string[]): Array<[ipaddr.IPv4 | ipaddr.IPv6, number]> {
	const ranges: Array<[ipaddr.IPv4 | ipaddr.IPv6, number]> = [];
	for (const value of values) {
		const trimmed = value.trim();
		if (!trimmed) continue;
		const [addressPart, bitsPart] = trimmed.split("/", 2);
		if (!addressPart || !ipaddr.isValid(addressPart)) continue;
		const prefix = ipaddr.parse(addressPart);
		const bits = bitsPart === undefined ? (prefix.kind() === "ipv4" ? 32 : 128) : Number(bitsPart);
		if (!Number.isInteger(bits) || bits < 0 || bits > (prefix.kind() === "ipv4" ? 32 : 128)) continue;
		ranges.push([prefix, bits]);
	}
	return ranges;
}

async function readBodyLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
	const contentLength = Number(response.headers.get("content-length") ?? "0");
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		throw new Error(`Response too large (${Math.round(contentLength / 1024 / 1024)}MB, limit ${Math.round(maxBytes / 1024 / 1024)}MB)`);
	}
	if (!response.body) return new Uint8Array(await response.arrayBuffer());
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => {});
			throw new Error(`Response too large (limit ${Math.round(maxBytes / 1024 / 1024)}MB)`);
		}
		chunks.push(value);
	}
	const result = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
	const charset = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1];
	const encoding = (charset || "utf-8") as ConstructorParameters<typeof TextDecoder>[0];
	try {
		return new TextDecoder(encoding).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

function describeFetchError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
	return cause && !message.includes(cause) ? `${message} (${cause})` : message;
}
