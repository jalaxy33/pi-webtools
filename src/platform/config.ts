import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import ipaddr from "ipaddr.js";
import { isObject } from "../shared/object.ts";
import {
	FETCH_FALLBACK_NAMES,
	PROVIDER_NAMES,
	type FetchFallbackName,
	type ProviderConfig,
	type ProviderName,
} from "./providers.ts";
export type Exposure = "direct" | "codemode" | "deferred";

export const DEFAULT_USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export type NetworkTransport = "auto" | "undici" | "curl";

export type AuthProfile = {
	name: string;
	hosts: string[];
	headers: Record<string, string>;
	cache: "off" | "session";
};

export type DocumentLocalMode = "auto" | "unpdf" | "command";
export type DocumentCommandOutput = "auto" | "stdout" | "file" | "dir";
export type DocumentOcrMode = "off" | "fallback" | "always";
export type DocumentOcrPurpose = "text_recognition" | "rich_layout_recognition";
export type DocumentImageMode = "save" | "ocr";

export type DocumentOcrConfig = {
	backend: "deepseek";
	mode: DocumentOcrMode;
	purpose: DocumentOcrPurpose;
	timeoutSeconds: number;
};

export type Config = {
	exposure: Exposure;
	search: {
		engines: ProviderName[];
		auto: boolean;
		numResults: number;
		maxSnippetChars: number;
		timeoutSeconds: number;
	};
	fetch: {
		fallbacks: FetchFallbackName[];
		maxInlineChars: number;
		timeoutSeconds: number;
		maxBytes: number;
		userAgent: string;
	};
	credentials: Partial<Record<ProviderName, ProviderConfig>>;
	repos: {
		enabled: boolean;
		timeoutSeconds: number;
		refreshHours: number;
	};
	documents: {
		enabled: boolean;
		maxMB: number;
		maxPages: number;
		local: DocumentLocalMode;
		command?: string[];
		commandOutput: DocumentCommandOutput;
		commandTimeoutSeconds: number;
		images: DocumentImageMode;
		ocr: DocumentOcrConfig;
	};
	network: {
		proxy?: string;
		noProxy: string[];
		transport: NetworkTransport;
		curl: string[];
	};
	auth: Record<string, AuthProfile>;
	cache: {
		dir: string;
		ttlHours: number;
		repoTtlDays: number;
	};
	ssrf: {
		allowRanges: string[];
		trustProxyDns: boolean;
	};
};

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

export function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export function configPath(): string {
	const explicit = process.env.PI_WEBTOOLS_CONFIG;
	return explicit ? resolvePath(explicit) : join(agentDir(), "webtools.json");
}

export function defaultCacheDir(): string {
	return join(agentDir(), "webtools-cache");
}

export function resolvePath(value: string): string {
	const expanded = expandEnv(value);
	if (expanded.startsWith("~/")) return join(homedir(), expanded.slice(2));
	if (expanded === "~") return homedir();
	return isAbsolute(expanded) ? expanded : resolve(expanded);
}

export function expandEnv(value: string): string {
	return value
		.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => process.env[name] ?? "")
		.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => process.env[name] ?? "");
}

export function loadConfig(path = configPath()): Config {
	if (!existsSync(path)) return defaults();
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
	} catch (error) {
		throw new ConfigError(`Failed to parse ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isObject(raw)) throw new ConfigError(`${path} must contain a JSON object`);
	try {
		return parseConfig(raw);
	} catch (error) {
		if (error instanceof ConfigError) throw new ConfigError(`${path}: ${error.message}`);
		throw error;
	}
}

export function defaults(): Config {
	return {
		exposure: "direct",
		search: {
			engines: [],
			auto: true,
			numResults: 5,
			maxSnippetChars: 500,
			timeoutSeconds: 30,
		},
		fetch: {
			fallbacks: ["jina", "firecrawl"],
			maxInlineChars: 30_000,
			timeoutSeconds: 30,
			maxBytes: 5 * 1024 * 1024,
			userAgent: DEFAULT_USER_AGENT,
		},
		credentials: {},
		repos: {
			enabled: true,
			timeoutSeconds: 60,
			refreshHours: 24 * 7,
		},
		documents: {
			enabled: true,
			maxMB: 20,
			maxPages: 100,
			local: "auto",
			commandOutput: "auto",
			commandTimeoutSeconds: 120,
			images: "save",
			ocr: {
				backend: "deepseek",
				mode: "off",
				purpose: "text_recognition",
				timeoutSeconds: 180,
			},
		},
		network: {
			noProxy: [],
			transport: "auto",
			curl: ["curl"],
		},
		auth: {},
		cache: {
			dir: defaultCacheDir(),
			ttlHours: 24,
			repoTtlDays: 7,
		},
		ssrf: {
			allowRanges: [],
			trustProxyDns: false,
		},
	};
}

function parseConfig(raw: Record<string, unknown>): Config {
	const config = defaults();
	const unknown = Object.keys(raw).find((key) =>
		!["exposure", "search", "fetch", "credentials", "providers", "repos", "github", "documents", "pdf", "network", "auth", "cache", "ssrf"].includes(key));
	if (unknown) throw new ConfigError(`unknown key "${unknown}"`);

	if (raw.exposure !== undefined) {
		if (raw.exposure !== "direct" && raw.exposure !== "codemode" && raw.exposure !== "deferred") {
			throw new ConfigError('exposure must be "direct", "codemode", or "deferred"');
		}
		config.exposure = raw.exposure;
	}

	const search = optionalObject(raw.search, "search");
	if (search) {
		const legacySearch = search.providers !== undefined || search.provider !== undefined || search.fallback !== undefined;
		const newSearch = search.engines !== undefined || search.auto !== undefined;
		if (newSearch) {
			if (legacySearch) throw new ConfigError("search.engines/search.auto cannot be combined with search.providers/provider/fallback");
			if (search.engines !== undefined) config.search.engines = engineList(search.engines);
			config.search.auto = search.auto === undefined ? search.engines === undefined : boolean(search.auto, "search.auto");
		} else if (search.providers !== undefined) {
			if (search.provider !== undefined || search.fallback !== undefined) {
				throw new ConfigError("search.providers cannot be combined with search.provider or search.fallback");
			}
			const providers = searchProviderList(search.providers);
			config.search.auto = providers.length === 0 || providers[0] === "auto";
			config.search.engines = (config.search.auto ? providers.slice(providers[0] === "auto" ? 1 : 0) : providers) as ProviderName[];
		} else {
			const rawProvider = optionalString(search.provider, "search.provider");
			const legacyProvider = rawProvider?.trim().toLowerCase();
			if (legacyProvider !== undefined && legacyProvider !== "auto" && !PROVIDER_NAMES.includes(legacyProvider as ProviderName)) {
				throw new ConfigError(`search.provider must be "auto" or one of: ${PROVIDER_NAMES.join(", ")}`);
			}
			const fallback = search.fallback === undefined ? [] : providerList(search.fallback, "search.fallback");
			if (legacyProvider === "auto" || (!legacyProvider && fallback.length > 0)) {
				config.search.auto = true;
				config.search.engines = fallback;
			} else if (legacyProvider) {
				config.search.auto = false;
				config.search.engines = [legacyProvider as ProviderName, ...fallback];
			}
		}
		if (search.numResults !== undefined) config.search.numResults = integer(search.numResults, "search.numResults", 1, 20);
		if (search.maxSnippetChars !== undefined) config.search.maxSnippetChars = integer(search.maxSnippetChars, "search.maxSnippetChars", 100, 4000);
		if (search.timeoutSeconds !== undefined) config.search.timeoutSeconds = integer(search.timeoutSeconds, "search.timeoutSeconds", 1, 120);
	}

	const fetch = optionalObject(raw.fetch, "fetch");
	if (fetch) {
		if (fetch.fallbacks !== undefined) {
			if (fetch.providers !== undefined) throw new ConfigError("fetch.fallbacks cannot be combined with fetch.providers");
			config.fetch.fallbacks = fallbackList(fetch.fallbacks);
		} else if (fetch.providers !== undefined) {
			config.fetch.fallbacks = legacyFallbackList(fetch.providers);
		}
		if (fetch.maxInlineChars !== undefined) config.fetch.maxInlineChars = integer(fetch.maxInlineChars, "fetch.maxInlineChars", 1000, 200_000);
		if (fetch.timeoutSeconds !== undefined) config.fetch.timeoutSeconds = integer(fetch.timeoutSeconds, "fetch.timeoutSeconds", 1, 300);
		if (fetch.maxBytes !== undefined) config.fetch.maxBytes = integer(fetch.maxBytes, "fetch.maxBytes", 1024 * 1024, 50 * 1024 * 1024);
		if (fetch.userAgent !== undefined) {
			if (typeof fetch.userAgent !== "string" || !fetch.userAgent.trim()) throw new ConfigError("fetch.userAgent must be a non-empty string");
			if (/[\r\n]/.test(fetch.userAgent)) throw new ConfigError("fetch.userAgent must not contain a newline");
			config.fetch.userAgent = fetch.userAgent.trim();
		}
	}

	const credentials = optionalObject(raw.credentials, "credentials");
	const legacyProviders = optionalObject(raw.providers, "providers");
	const credentialSource = credentials ?? legacyProviders;
	if (credentialSource) {
		const field = credentials ? "credentials" : "providers";
		for (const [name, value] of Object.entries(credentialSource)) {
			if (!PROVIDER_NAMES.includes(name as ProviderName)) {
				throw new ConfigError(`${field}.${name} is not a known provider (${PROVIDER_NAMES.join(", ")})`);
			}
			if (!isObject(value)) throw new ConfigError(`${field}.${name} must be an object`);
			const apiKey = optionalString(value.apiKey, `${field}.${name}.apiKey`);
			const baseUrl = optionalString(value.baseUrl, `${field}.${name}.baseUrl`);
			config.credentials[name as ProviderName] = {
				...(apiKey !== undefined ? { apiKey: expandEnv(apiKey) } : {}),
				...(baseUrl !== undefined ? { baseUrl: trimSlash(expandEnv(baseUrl)) } : {}),
			};
		}
	}

	const network = optionalObject(raw.network, "network");
	if (network) {
		if (network.proxy !== undefined) {
			if (typeof network.proxy !== "string") throw new ConfigError("network.proxy must be a string");
			const proxy = expandEnv(network.proxy).trim();
			if (proxy) validateProxyUrl(proxy, "network.proxy");
			config.network.proxy = proxy;
		}
		if (network.noProxy !== undefined) config.network.noProxy = stringList(network.noProxy, "network.noProxy", true).map(expandEnv);
		if (network.transport !== undefined) {
			if (network.transport !== "auto" && network.transport !== "undici" && network.transport !== "curl") {
				throw new ConfigError('network.transport must be "auto", "undici", or "curl"');
			}
			config.network.transport = network.transport;
		}
		if (network.curl !== undefined) config.network.curl = commandList(network.curl, "network.curl");
	}

	const auth = optionalObject(raw.auth, "auth");
	if (auth) {
		for (const [name, value] of Object.entries(auth)) {
			config.auth[name] = parseAuthProfile(name, value);
		}
	}

	const repos = optionalObject(raw.repos, "repos");
	const legacyGithub = optionalObject(raw.github, "github");
	const repoSource = repos ?? legacyGithub;
	if (repoSource) {
		const field = repos ? "repos" : "github";
		if (repoSource.enabled !== undefined) config.repos.enabled = boolean(repoSource.enabled, `${field}.enabled`);
		if (repoSource.timeoutSeconds !== undefined) config.repos.timeoutSeconds = integer(repoSource.timeoutSeconds, `${field}.timeoutSeconds`, 5, 600);
		if (repoSource.refreshHours !== undefined) config.repos.refreshHours = integer(repoSource.refreshHours, `${field}.refreshHours`, 1, 24 * 365);
	}

	const documents = optionalObject(raw.documents, "documents");
	const legacyPdf = optionalObject(raw.pdf, "pdf");
	const documentSource = documents ?? legacyPdf;
	if (documentSource) {
		const field = documents ? "documents" : "pdf";
		if (documentSource.enabled !== undefined) config.documents.enabled = boolean(documentSource.enabled, `${field}.enabled`);
		const maxMB = documentSource.maxMB ?? documentSource.maxSizeMB;
		if (maxMB !== undefined) config.documents.maxMB = integer(maxMB, `${field}.maxMB`, 1, 50);
		if (documentSource.maxPages !== undefined) config.documents.maxPages = integer(documentSource.maxPages, `${field}.maxPages`, 1, 1000);
		const local = documentSource.local ?? documentSource.provider;
		if (local !== undefined) {
			if (local !== "auto" && local !== "unpdf" && local !== "command") {
				throw new ConfigError(`${field}.local must be "auto", "unpdf", or "command"`);
			}
			config.documents.local = local;
		}
		if (documentSource.command !== undefined) config.documents.command = commandList(documentSource.command, `${field}.command`);
		if (documentSource.commandOutput !== undefined) {
			if (documentSource.commandOutput !== "auto" && documentSource.commandOutput !== "stdout" && documentSource.commandOutput !== "file" && documentSource.commandOutput !== "dir") {
				throw new ConfigError(`${field}.commandOutput must be "auto", "stdout", "file", or "dir"`);
			}
			config.documents.commandOutput = documentSource.commandOutput;
		}
		if (documentSource.commandTimeoutSeconds !== undefined) config.documents.commandTimeoutSeconds = integer(documentSource.commandTimeoutSeconds, `${field}.commandTimeoutSeconds`, 1, 600);
		if (documentSource.images !== undefined) {
			if (documentSource.images !== "save" && documentSource.images !== "ocr") throw new ConfigError(`${field}.images must be "save" or "ocr"`);
			config.documents.images = documentSource.images;
		}
		if (documentSource.ocr !== undefined) parseOcr(documentSource.ocr, field, config);
		// Legacy flat fields from the pdf section.
		if (documentSource.ocrPurpose !== undefined) parseOcrPurpose(documentSource.ocrPurpose, `${field}.ocrPurpose`, config);
		if (documentSource.ocrTimeoutSeconds !== undefined) config.documents.ocr.timeoutSeconds = integer(documentSource.ocrTimeoutSeconds, `${field}.ocrTimeoutSeconds`, 1, 300);
		if (documentSource.ocrProvider !== undefined) {
			if (documentSource.ocrProvider !== "deepseek") throw new ConfigError(`${field}.ocrProvider must be "deepseek"`);
			config.documents.ocr.backend = documentSource.ocrProvider;
		}
		if (config.documents.local === "command" && !config.documents.command) {
			throw new ConfigError(`${field}.local "command" requires ${field}.command`);
		}
		if (config.documents.images === "ocr" && config.documents.ocr.mode === "off") {
			throw new ConfigError(`${field}.images "ocr" requires ${field}.ocr.mode not to be "off"`);
		}
	}

	const cache = optionalObject(raw.cache, "cache");
	if (cache) {
		if (cache.dir !== undefined) {
			if (typeof cache.dir !== "string" || !cache.dir.trim()) throw new ConfigError("cache.dir must be a non-empty string");
			config.cache.dir = resolvePath(cache.dir);
		}
		if (cache.ttlHours !== undefined) config.cache.ttlHours = integer(cache.ttlHours, "cache.ttlHours", 1, 24 * 365);
		if (cache.repoTtlDays !== undefined) config.cache.repoTtlDays = integer(cache.repoTtlDays, "cache.repoTtlDays", 1, 3650);
	}

	const ssrf = optionalObject(raw.ssrf, "ssrf");
	if (ssrf) {
		if (ssrf.allowRanges !== undefined) {
			if (!Array.isArray(ssrf.allowRanges) || ssrf.allowRanges.some((value) => typeof value !== "string")) {
				throw new ConfigError("ssrf.allowRanges must be an array of CIDR strings");
			}
			for (const range of ssrf.allowRanges as string[]) {
				const value = range.trim();
				if (value === "0.0.0.0/0" || value === "::/0") {
					throw new ConfigError("ssrf.allowRanges must not contain 0.0.0.0/0 or ::/0");
				}
				if (!ipaddr.isValidCIDR(value) && !ipaddr.isValid(value)) {
					throw new ConfigError(`ssrf.allowRanges contains an invalid CIDR: ${JSON.stringify(range)}`);
				}
			}
			config.ssrf.allowRanges = (ssrf.allowRanges as string[]).map((range) => range.trim());
		}
		if (ssrf.trustProxyDns !== undefined) config.ssrf.trustProxyDns = boolean(ssrf.trustProxyDns, "ssrf.trustProxyDns");
	}

	return config;
}

function searchProviderList(value: unknown): Array<ProviderName | "auto"> {
	if (!Array.isArray(value)) throw new ConfigError("search.providers must be an array");
	const names: Array<ProviderName | "auto"> = [];
	for (const [index, entry] of value.entries()) {
		if (typeof entry !== "string") throw new ConfigError("search.providers must contain provider names");
		const name = entry.trim().toLowerCase();
		if (name === "auto") {
			if (index !== 0) throw new ConfigError('search.providers may use "auto" only as the first entry');
			if (names.includes("auto")) throw new ConfigError('search.providers contains a duplicate: auto');
			names.push("auto");
			continue;
		}
		if (!PROVIDER_NAMES.includes(name as ProviderName)) {
			throw new ConfigError(`search.providers contains an unknown provider: ${entry}`);
		}
		if (names.includes(name as ProviderName)) throw new ConfigError(`search.providers contains a duplicate: ${name}`);
		names.push(name as ProviderName);
	}
	return names;
}

function engineList(value: unknown): ProviderName[] {
	if (!Array.isArray(value)) throw new ConfigError("search.engines must be an array");
	const names: ProviderName[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || !PROVIDER_NAMES.includes(entry.trim().toLowerCase() as ProviderName)) {
			throw new ConfigError(`search.engines contains an unknown provider: ${String(entry)}`);
		}
		const name = entry.trim().toLowerCase() as ProviderName;
		if (names.includes(name)) throw new ConfigError(`search.engines contains a duplicate: ${name}`);
		names.push(name);
	}
	return names;
}

function providerList(value: unknown, field: string): ProviderName[] {
	if (!Array.isArray(value)) throw new ConfigError(`${field} must be an array`);
	const names: ProviderName[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || !PROVIDER_NAMES.includes(entry.trim().toLowerCase() as ProviderName)) {
			throw new ConfigError(`${field} contains an unknown provider: ${String(entry)}`);
		}
		const name = entry.trim().toLowerCase() as ProviderName;
		if (names.includes(name)) throw new ConfigError(`${field} contains a duplicate: ${name}`);
		names.push(name);
	}
	return names;
}

function fallbackList(value: unknown): FetchFallbackName[] {
	if (!Array.isArray(value)) throw new ConfigError("fetch.fallbacks must be an array");
	const names: FetchFallbackName[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || !FETCH_FALLBACK_NAMES.includes(entry.trim().toLowerCase() as FetchFallbackName)) {
			throw new ConfigError(`fetch.fallbacks contains an unknown provider: ${String(entry)}`);
		}
		const name = entry.trim().toLowerCase() as FetchFallbackName;
		if (names.includes(name)) throw new ConfigError(`fetch.fallbacks contains a duplicate: ${name}`);
		names.push(name);
	}
	return names;
}

function legacyFallbackList(value: unknown): FetchFallbackName[] {
	if (!Array.isArray(value) || value.length === 0) throw new ConfigError("fetch.providers must be a non-empty array");
	const names: FetchFallbackName[] = [];
	for (const entry of value) {
		const name = typeof entry === "string" ? entry.trim().toLowerCase() : "";
		if (name !== "http" && !FETCH_FALLBACK_NAMES.includes(name as FetchFallbackName)) {
			throw new ConfigError(`fetch.providers contains an unknown provider: ${String(entry)}`);
		}
		if (name !== "http" && names.includes(name as FetchFallbackName)) {
			throw new ConfigError(`fetch.providers contains a duplicate: ${name}`);
		}
		if (name !== "http") names.push(name as FetchFallbackName);
	}
	return names;
}

export function trimSlash(value: string): string {
	return value.replace(/\/+$/, "");
}

function parseOcr(value: unknown, field: string, config: Config): void {
	if (typeof value === "string") {
		if (value !== "off" && value !== "fallback" && value !== "always") throw new ConfigError(`${field}.ocr must be "off", "fallback", or "always"`);
		config.documents.ocr.mode = value;
		return;
	}
	if (!isObject(value)) throw new ConfigError(`${field}.ocr must be a string or an object`);
	const backend = value.backend ?? value.provider;
	if (backend !== undefined) {
		if (backend !== "deepseek") throw new ConfigError(`${field}.ocr.backend must be "deepseek"`);
		config.documents.ocr.backend = backend;
	}
	if (value.mode !== undefined) {
		if (value.mode !== "off" && value.mode !== "fallback" && value.mode !== "always") throw new ConfigError(`${field}.ocr.mode must be "off", "fallback", or "always"`);
		config.documents.ocr.mode = value.mode;
	}
	if (value.purpose !== undefined) parseOcrPurpose(value.purpose, `${field}.ocr.purpose`, config);
	if (value.timeoutSeconds !== undefined) config.documents.ocr.timeoutSeconds = integer(value.timeoutSeconds, `${field}.ocr.timeoutSeconds`, 1, 300);
}

function parseOcrPurpose(value: unknown, label: string, config: Config): void {
	if (value !== "text_recognition" && value !== "rich_layout_recognition") {
		throw new ConfigError(`${label} must be "text_recognition" or "rich_layout_recognition"`);
	}
	config.documents.ocr.purpose = value;
}

function parseAuthProfile(name: string, value: unknown): AuthProfile {
	if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
		throw new ConfigError(`auth profile name ${JSON.stringify(name)} must start with a letter and contain only letters, numbers, underscores, or hyphens`);
	}
	if (!isObject(value)) throw new ConfigError(`auth.${name} must be an object`);
	const hosts = stringList(value.hosts, `auth.${name}.hosts`, false).map(normalizeHostname);
	if (hosts.length === 0) throw new ConfigError(`auth.${name}.hosts must not be empty`);
	if (!isObject(value.headers)) throw new ConfigError(`auth.${name}.headers must be an object`);
	const headers: Record<string, string> = {};
	for (const [header, headerValue] of Object.entries(value.headers)) {
		if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header)) throw new ConfigError(`auth.${name}.headers contains an invalid header name: ${JSON.stringify(header)}`);
		if (typeof headerValue !== "string") throw new ConfigError(`auth.${name}.headers.${header} must be a string`);
		const expanded = expandEnv(headerValue);
		if (!expanded && headerValue.trim()) throw new ConfigError(`auth.${name}.headers.${header} expands to an empty value; set its environment variable`);
		if (/[\r\n]/.test(expanded)) throw new ConfigError(`auth.${name}.headers.${header} must not contain a newline`);
		headers[header] = expanded;
	}
	if (Object.keys(headers).length === 0) throw new ConfigError(`auth.${name}.headers must not be empty`);
	let cache: AuthProfile["cache"] = "off";
	if (value.cache !== undefined) {
		if (value.cache !== "off" && value.cache !== "session") throw new ConfigError(`auth.${name}.cache must be "off" or "session"`);
		cache = value.cache;
	}
	return { name, hosts, headers, cache };
}

function stringList(value: unknown, field: string, allowEmpty: boolean): string[] {
	if (!Array.isArray(value)) throw new ConfigError(`${field} must be an array`);
	const result: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || !entry.trim()) throw new ConfigError(`${field} must contain non-empty strings`);
		const trimmed = entry.trim();
		if (!result.includes(trimmed)) result.push(trimmed);
	}
	if (!allowEmpty && result.length === 0) throw new ConfigError(`${field} must not be empty`);
	return result;
}

function commandList(value: unknown, field: string): string[] {
	if (typeof value === "string") {
		if (!value.trim()) throw new ConfigError(`${field} must be a non-empty string or array`);
		return [value.trim()];
	}
	return stringList(value, field, false);
}

function normalizeHostname(value: string): string {
	const host = value.toLowerCase().replace(/\.$/, "");
	if (!host || host.startsWith(".") || host.endsWith(".") || /[\s\\/?:#@*]/.test(host)) {
		throw new ConfigError(`invalid hostname in auth profile: ${JSON.stringify(value)}`);
	}
	if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)) {
		throw new ConfigError(`invalid hostname in auth profile: ${JSON.stringify(value)}`);
	}
	return host;
}

function validateProxyUrl(value: string, field: string): void {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new ConfigError(`${field} must be a valid proxy URL: ${JSON.stringify(value)}`);
	}
	if (!["http:", "https:", "socks4:", "socks5:", "socks5h:"].includes(url.protocol)) {
		throw new ConfigError(`${field} must use http://, https://, socks4://, socks5://, or socks5h://`);
	}
	if (!url.hostname) throw new ConfigError(`${field} must include a host`);
}

function optionalObject(value: unknown, field: string): Record<string, unknown> | undefined {
	if (value === undefined) return undefined;
	if (!isObject(value)) throw new ConfigError(`${field} must be an object`);
	return value;
}

function optionalString(value: unknown, field: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new ConfigError(`${field} must be a string`);
	return value;
}

function integer(value: unknown, field: string, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
		throw new ConfigError(`${field} must be an integer from ${min} to ${max}`);
	}
	return value;
}

function boolean(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") throw new ConfigError(`${field} must be true or false`);
	return value;
}
