import type { Config } from "./config.ts";

export type ProxyDecision = {
	proxy: string | null;
	source: "config" | "env" | "none";
};

const PROXY_PROTOCOLS = new Set(["http:", "https:", "socks4:", "socks4a:", "socks5:", "socks5h:"]);

export function resolveProxy(url: URL, config: Config): ProxyDecision {
	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (isAlwaysBypassed(hostname)) return { proxy: null, source: "none" };
	const port = url.port || (url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "");
	if (noProxyMatches(hostname, port, config)) return { proxy: null, source: "none" };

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

export function redactProxy(value: string): string {
	try {
		const url = new URL(value);
		if (url.username) url.username = "redacted";
		if (url.password) url.password = "redacted";
		return url.toString();
	} catch {
		return value;
	}
}
