import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import ipaddr from "ipaddr.js";
import {
	BUILTINS,
	BackendError,
	DEFAULT_DOCUMENT_EXTRACTORS,
	DEFAULT_FETCH_BACKENDS,
	DEFAULT_REPOS_BACKENDS,
	DOCUMENT_FORMATS,
	isBackendAvailable,
	resolveBackends,
	type BackendEntry,
	type Capability,
	type CommandSettings,
	type DocumentFormat,
	type HttpSettings,
	type RepoLayout,
	type ResolvedBackend,
} from "./backends.ts";
import { isObject } from "../shared/object.ts";

export type Exposure = "direct" | "codemode" | "deferred";
export type NetworkTransport = "auto" | "undici" | "curl";

export type AuthProfile = {
	name: string;
	hosts: string[];
	headers: Record<string, string>;
	cache: "off" | "session";
};

export type DocumentExtractor = {
	backend: string;
	formats?: DocumentFormat[];
	output?: "text" | "layout";
	maxPages?: number;
	timeoutSeconds?: number;
};

export type Config = {
	exposure: Exposure;
	maxInlineContentChars: number;
	maxContentChars: number;
	backends: Record<string, ResolvedBackend>;
	search: {
		enabled: boolean;
		engines: string[];
		multiEngine: boolean;
		numResults: number;
		maxSnippetChars: number;
		timeoutSeconds: number;
		maxInlineContentChars?: number;
	};
	fetch: {
		enabled: boolean;
		backends: string[];
		timeoutSeconds: number;
		maxBytes: number;
		maxContentChars?: number;
		maxInlineContentChars?: number;
		userAgent: string;
		auth: Record<string, AuthProfile>;
	};
	repos: {
		enabled: boolean;
		backends: string[];
		timeoutSeconds: number;
		refreshHours: number;
		mirrors: Record<string, string[]>;
	};
	documents: {
		enabled: boolean;
		maxMB: number;
		maxPages: number;
		maxContentChars?: number;
		timeoutSeconds: number;
		unhandled: "save" | "error";
		extractors: DocumentExtractor[];
	};
	network: {
		proxy?: string;
		noProxy: string[];
		transport: NetworkTransport;
		curl: string[];
		ssrf: {
			allowRanges: string[];
			trustProxyDns: boolean;
		};
	};
	cache: {
		dir: string;
		retainHours: number;
		repoRetainDays: number;
		maxMB: number;
	};
};

export const DEFAULT_USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const CAPABILITIES: Capability[] = ["search", "fetch", "documents", "repos"];
const REPO_LAYOUTS: RepoLayout[] = ["auto", "github", "gitlab", "bitbucket", "gitea", "generic"];
const TOP_LEVEL_KEYS = ["$schema", "exposure", "maxInlineContentChars", "maxContentChars", "backends", "search", "fetch", "repos", "documents", "network", "cache"];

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
	const uid = typeof process.getuid === "function" ? process.getuid() : "user";
	return join(tmpdir(), `pi-web-tools-${uid}`);
}

export function resolvePath(value: string): string {
	const expanded = value.startsWith("~/") ? join(homedir(), value.slice(2)) : value === "~" ? homedir() : value;
	return isAbsolute(expanded) ? expanded : resolve(expanded);
}

export function expandEnv(value: string, field: string): string {
	return value.replace(/\$(\$|\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (_match, token: string, braced?: string, bare?: string) => {
		if (token === "$") return "$";
		const name = braced ?? bare ?? "";
		const resolved = process.env[name];
		if (resolved === undefined || resolved === "") {
			throw new ConfigError(`${field} references unset environment variable ${name}`);
		}
		return resolved;
	});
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
		if (error instanceof BackendError) throw new ConfigError(`${path}: ${error.message}`);
		throw error;
	}
}

export function defaults(): Config {
	return {
		exposure: "direct",
		maxInlineContentChars: 30_000,
		maxContentChars: 2_000_000,
		backends: resolveBackends({}),
		search: {
			enabled: true,
			engines: [],
			multiEngine: false,
			numResults: 5,
			maxSnippetChars: 500,
			timeoutSeconds: 30,
		},
		fetch: {
			enabled: true,
			backends: [...DEFAULT_FETCH_BACKENDS],
			timeoutSeconds: 30,
			maxBytes: 5 * 1024 * 1024,
			userAgent: DEFAULT_USER_AGENT,
			auth: {},
		},
		repos: {
			enabled: true,
			backends: [...DEFAULT_REPOS_BACKENDS],
			timeoutSeconds: 60,
			refreshHours: 168,
			mirrors: {},
		},
		documents: {
			enabled: true,
			maxMB: 20,
			maxPages: 100,
			timeoutSeconds: 120,
			unhandled: "save",
			extractors: DEFAULT_DOCUMENT_EXTRACTORS.map((extractor) => ({ ...extractor })),
		},
		network: {
			noProxy: [],
			transport: "auto",
			curl: ["curl"],
			ssrf: { allowRanges: [], trustProxyDns: false },
		},
		cache: {
			dir: defaultCacheDir(),
			retainHours: 24,
			repoRetainDays: 7,
			maxMB: 2048,
		},
	};
}

function parseConfig(raw: Record<string, unknown>): Config {
	const config = defaults();
	const unknown = Object.keys(raw).find((key) => !TOP_LEVEL_KEYS.includes(key));
	if (unknown) throw new ConfigError(`unknown key "${unknown}"`);
	if (raw.$schema !== undefined && typeof raw.$schema !== "string") throw new ConfigError("$schema must be a string");

	if (raw.exposure !== undefined) {
		if (raw.exposure !== "direct" && raw.exposure !== "codemode" && raw.exposure !== "deferred") {
			throw new ConfigError('exposure must be "direct", "codemode", or "deferred"');
		}
		config.exposure = raw.exposure;
	}
	if (raw.maxInlineContentChars !== undefined) config.maxInlineContentChars = integer(raw.maxInlineContentChars, "maxInlineContentChars", 1000, 200_000);
	if (raw.maxContentChars !== undefined) config.maxContentChars = integer(raw.maxContentChars, "maxContentChars", 10_000, 10_000_000);

	if (raw.backends !== undefined) {
		if (!isObject(raw.backends)) throw new ConfigError("backends must be an object");
		const entries = parseBackendEntries(raw.backends);
		try {
			config.backends = resolveBackends(entries);
		} catch (error) {
			throw new ConfigError(error instanceof Error ? error.message : String(error));
		}
	}

	parseSearch(raw.search, config);
	parseFetch(raw.fetch, config);
	parseRepos(raw.repos, config);
	parseDocuments(raw.documents, config);
	parseNetwork(raw.network, config);
	parseCache(raw.cache, config);
	return config;
}

function parseBackendEntries(raw: Record<string, unknown>): Record<string, BackendEntry> {
	const entries: Record<string, BackendEntry> = {};
	for (const [name, value] of Object.entries(raw)) {
		if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
			throw new ConfigError(`backend name ${JSON.stringify(name)} must start with a letter and use only letters, numbers, underscores, or hyphens`);
		}
		if (!isObject(value)) throw new ConfigError(`backends.${name} must be an object`);
		rejectUnknownKeys(value, ["inherit", "apiKey", "baseUrl", "command", "http", "hosts", "layout"], `backends.${name}`);
		const entry: BackendEntry = {};
		if (value.inherit !== undefined) entry.inherit = nonEmptyString(value.inherit, `backends.${name}.inherit`);
		if (value.apiKey !== undefined) entry.apiKey = expandEnv(nonEmptyString(value.apiKey, `backends.${name}.apiKey`), `backends.${name}.apiKey`);
		if (value.baseUrl !== undefined) entry.baseUrl = trimSlash(expandEnv(nonEmptyString(value.baseUrl, `backends.${name}.baseUrl`), `backends.${name}.baseUrl`));
		if (value.hosts !== undefined) entry.hosts = hostList(value.hosts, `backends.${name}.hosts`);
		if (value.layout !== undefined) entry.layout = repoLayout(value.layout, `backends.${name}.layout`);
		if (value.command !== undefined) entry.command = parseCommand(value.command, `backends.${name}.command`);
		if (value.http !== undefined) entry.http = parseHttp(value.http, `backends.${name}.http`);
		if (entry.command && entry.http) throw new ConfigError(`backends.${name} cannot define both command and http`);
		if (entry.command && (entry.apiKey !== undefined || entry.baseUrl !== undefined)) {
			throw new ConfigError(`backends.${name}: command backends do not accept apiKey or baseUrl`);
		}
		if ((entry.command || entry.http) && (entry.hosts !== undefined || entry.layout !== undefined)) {
			throw new ConfigError(`backends.${name}: put hosts inside command/http for new backends`);
		}
		entries[name] = entry;
	}
	return entries;
}

function parseCommand(value: unknown, field: string): CommandSettings {
	if (!isObject(value)) throw new ConfigError(`${field} must be an object`);
	rejectUnknownKeys(value, ["argv", "provides", "formats", "paged", "hosts"], field);
	if (!Array.isArray(value.argv) || value.argv.length === 0) throw new ConfigError(`${field}.argv must be a non-empty array`);
	const argv = value.argv.map((entry, index) => nonEmptyString(entry, `${field}.argv[${index}]`, false));
	const provides = capabilityList(value.provides, `${field}.provides`);
	const formats = value.formats === undefined ? undefined : documentFormatList(value.formats, `${field}.formats`);
	const hasDocuments = provides.includes("documents");
	const hasRepos = provides.includes("repos");
	if (hasDocuments && (!formats || formats.length === 0)) throw new ConfigError(`${field}.formats is required for documents`);
	if (!hasDocuments && formats) throw new ConfigError(`${field}.formats is only valid for documents`);
	const paged = value.paged === undefined ? false : boolean(value.paged, `${field}.paged`);
	if (!hasDocuments && paged) throw new ConfigError(`${field}.paged is only valid for documents`);
	const hosts = value.hosts === undefined ? undefined : hostList(value.hosts, `${field}.hosts`);
	if (hasRepos && (!hosts || hosts.length === 0)) throw new ConfigError(`${field}.hosts is required for repos`);
	if (!hasRepos && hosts) throw new ConfigError(`${field}.hosts is only valid for repos`);
	return { argv, provides, ...(formats ? { formats } : {}), paged, ...(hosts ? { hosts } : {}) };
}

function parseHttp(value: unknown, field: string): HttpSettings {
	if (!isObject(value)) throw new ConfigError(`${field} must be an object`);
	rejectUnknownKeys(value, ["provides", "paths", "auth", "headers", "formats", "paged", "hosts"], field);
	const provides = capabilityList(value.provides, `${field}.provides`);
	let paths: HttpSettings["paths"];
	if (value.paths !== undefined) {
		if (!isObject(value.paths)) throw new ConfigError(`${field}.paths must be an object`);
		paths = {};
		for (const [key, entry] of Object.entries(value.paths)) {
			if (!CAPABILITIES.includes(key as Capability)) throw new ConfigError(`${field}.paths has an unknown capability "${key}"`);
			if (typeof entry !== "string" || !entry.startsWith("/")) throw new ConfigError(`${field}.paths.${key} must be a path starting with /`);
			paths[key as Capability] = entry;
		}
	}
	let auth: HttpSettings["auth"];
	if (value.auth !== undefined) {
		if (!isObject(value.auth)) throw new ConfigError(`${field}.auth must be an object`);
		rejectUnknownKeys(value.auth, ["header", "value"], `${field}.auth`);
		auth = {
			header: nonEmptyString(value.auth.header, `${field}.auth.header`, false),
			value: nonEmptyString(value.auth.value, `${field}.auth.value`, false),
		};
		if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(auth.header)) throw new ConfigError(`${field}.auth.header is not a valid header name`);
		if (reservedHeader(auth.header)) throw new ConfigError(`${field}.auth.header must not override ${auth.header}`);
		if (/[\r\n]/.test(auth.value)) throw new ConfigError(`${field}.auth.value must not contain a newline`);
		const count = (auth.value.match(/\{\{apiKey\}\}/g) ?? []).length;
		if (count !== 1) throw new ConfigError(`${field}.auth.value must contain exactly one {{apiKey}}`);
		const unknown = auth.value.match(/\{\{(?!apiKey\}\})[^}]*\}\}/);
		if (unknown) throw new ConfigError(`${field}.auth.value contains an unknown placeholder: ${unknown[0]}`);
	}
	let headers: Record<string, string> | undefined;
	if (value.headers !== undefined) {
		if (!isObject(value.headers)) throw new ConfigError(`${field}.headers must be an object`);
		headers = {};
		for (const [header, headerValue] of Object.entries(value.headers)) {
			if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header)) throw new ConfigError(`${field}.headers has an invalid header name: ${JSON.stringify(header)}`);
			if (reservedHeader(header)) throw new ConfigError(`${field}.headers must not override ${header}`);
			headers[header] = expandEnv(nonEmptyString(headerValue, `${field}.headers.${header}`, false), `${field}.headers.${header}`);
		}
	}
	const formats = value.formats === undefined ? undefined : documentFormatList(value.formats, `${field}.formats`);
	const hasDocuments = provides.includes("documents");
	const hasRepos = provides.includes("repos");
	if (hasDocuments && (!formats || formats.length === 0)) throw new ConfigError(`${field}.formats is required for documents`);
	if (!hasDocuments && formats) throw new ConfigError(`${field}.formats is only valid for documents`);
	const paged = value.paged === undefined ? false : boolean(value.paged, `${field}.paged`);
	if (!hasDocuments && paged) throw new ConfigError(`${field}.paged is only valid for documents`);
	const hosts = value.hosts === undefined ? undefined : hostList(value.hosts, `${field}.hosts`);
	if (hasRepos && (!hosts || hosts.length === 0)) throw new ConfigError(`${field}.hosts is required for repos`);
	if (!hasRepos && hosts) throw new ConfigError(`${field}.hosts is only valid for repos`);
	return {
		provides,
		...(paths ? { paths } : {}),
		...(auth ? { auth } : {}),
		...(headers ? { headers } : {}),
		...(formats ? { formats } : {}),
		paged,
		...(hosts ? { hosts } : {}),
	};
}

function parseSearch(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("search must be an object");
	rejectUnknownKeys(value, ["enabled", "engines", "multiEngine", "numResults", "maxSnippetChars", "timeoutSeconds", "maxInlineContentChars"], "search");
	if (value.enabled !== undefined) config.search.enabled = boolean(value.enabled, "search.enabled");
	if (value.engines !== undefined) {
		const names = backendNameList(value.engines, "search.engines");
		for (const name of names) requireBackend(config, name, "search", "search.engines");
		config.search.engines = names;
	}
	if (value.multiEngine !== undefined) config.search.multiEngine = boolean(value.multiEngine, "search.multiEngine");
	if (value.numResults !== undefined) config.search.numResults = integer(value.numResults, "search.numResults", 1, 20);
	if (value.maxSnippetChars !== undefined) config.search.maxSnippetChars = integer(value.maxSnippetChars, "search.maxSnippetChars", 100, 4000);
	if (value.timeoutSeconds !== undefined) config.search.timeoutSeconds = integer(value.timeoutSeconds, "search.timeoutSeconds", 1, 120);
	if (value.maxInlineContentChars !== undefined) config.search.maxInlineContentChars = integer(value.maxInlineContentChars, "search.maxInlineContentChars", 1000, 200_000);
}

function parseFetch(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("fetch must be an object");
	rejectUnknownKeys(value, ["enabled", "backends", "timeoutSeconds", "maxBytes", "maxContentChars", "maxInlineContentChars", "userAgent", "auth"], "fetch");
	if (value.enabled !== undefined) config.fetch.enabled = boolean(value.enabled, "fetch.enabled");
	if (value.backends !== undefined) {
		const names = backendNameList(value.backends, "fetch.backends");
		for (const name of names) requireBackend(config, name, "fetch", "fetch.backends");
		config.fetch.backends = names;
	}
	if (value.timeoutSeconds !== undefined) config.fetch.timeoutSeconds = integer(value.timeoutSeconds, "fetch.timeoutSeconds", 1, 300);
	if (value.maxBytes !== undefined) config.fetch.maxBytes = integer(value.maxBytes, "fetch.maxBytes", 1024 * 1024, 50 * 1024 * 1024);
	if (value.maxContentChars !== undefined) config.fetch.maxContentChars = integer(value.maxContentChars, "fetch.maxContentChars", 10_000, 10_000_000);
	if (value.maxInlineContentChars !== undefined) config.fetch.maxInlineContentChars = integer(value.maxInlineContentChars, "fetch.maxInlineContentChars", 1000, 200_000);
	if (value.userAgent !== undefined) {
		const userAgent = nonEmptyString(value.userAgent, "fetch.userAgent", false);
		if (/[\r\n]/.test(userAgent)) throw new ConfigError("fetch.userAgent must not contain a newline");
		config.fetch.userAgent = userAgent;
	}
	if (value.auth !== undefined) {
		if (!isObject(value.auth)) throw new ConfigError("fetch.auth must be an object");
		for (const [name, profile] of Object.entries(value.auth)) config.fetch.auth[name] = parseAuthProfile(name, profile);
	}
}

function parseRepos(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("repos must be an object");
	rejectUnknownKeys(value, ["enabled", "backends", "timeoutSeconds", "refreshHours", "mirrors"], "repos");
	if (value.enabled !== undefined) config.repos.enabled = boolean(value.enabled, "repos.enabled");
	if (value.backends !== undefined) {
		const names = backendNameList(value.backends, "repos.backends");
		for (const name of names) requireBackend(config, name, "repos", "repos.backends");
		config.repos.backends = names;
	}
	if (value.timeoutSeconds !== undefined) config.repos.timeoutSeconds = integer(value.timeoutSeconds, "repos.timeoutSeconds", 5, 600);
	if (value.refreshHours !== undefined) config.repos.refreshHours = integer(value.refreshHours, "repos.refreshHours", 1, 24 * 365);
	if (value.mirrors !== undefined) config.repos.mirrors = parseMirrors(value.mirrors);
}

function parseMirrors(value: unknown): Record<string, string[]> {
	if (!isObject(value)) throw new ConfigError("repos.mirrors must be an object");
	const mirrors: Record<string, string[]> = {};
	for (const [host, entry] of Object.entries(value)) {
		if (!host || /[\s/:]/.test(host)) throw new ConfigError(`repos.mirrors has an invalid host: ${JSON.stringify(host)}`);
		const list = typeof entry === "string" ? [entry] : entry;
		if (!Array.isArray(list) || list.length === 0) throw new ConfigError(`repos.mirrors.${host} must be a string or a non-empty array`);
		mirrors[host] = list.map((item, index) => {
			const template = nonEmptyString(item, `repos.mirrors.${host}[${index}]`, false);
			validateMirrorTemplate(template, `repos.mirrors.${host}[${index}]`);
			return template;
		});
	}
	return mirrors;
}

function validateMirrorTemplate(template: string, field: string): void {
	const placeholders = [...template.matchAll(/\{\{([^}]*)\}\}/g)].map((match) => match[1]!);
	const allowed = ["host", "namespace", "repo", "ref", "path", "url"];
	for (const placeholder of placeholders) {
		if (!allowed.includes(placeholder)) throw new ConfigError(`${field} contains an unknown placeholder: {{${placeholder}}}`);
	}
	if (placeholders.length === 0) return;
	const hasRepo = placeholders.includes("repo");
	const hasNamespace = placeholders.includes("namespace");
	if (!placeholders.includes("url") && !(hasRepo && hasNamespace)) {
		throw new ConfigError(`${field} must use {{url}} or both {{namespace}} and {{repo}}`);
	}
	const stray = template.replace(/\{\{[^}]*\}\}/g, "");
	if (stray.includes("{{") || stray.includes("}}")) throw new ConfigError(`${field} has an unbalanced placeholder`);
}

function parseDocuments(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("documents must be an object");
	rejectUnknownKeys(value, ["enabled", "maxMB", "maxPages", "maxContentChars", "timeoutSeconds", "unhandled", "extractors"], "documents");
	const maxPagesSet = value.maxPages !== undefined;
	if (value.enabled !== undefined) config.documents.enabled = boolean(value.enabled, "documents.enabled");
	if (value.maxMB !== undefined) config.documents.maxMB = integer(value.maxMB, "documents.maxMB", 1, 50);
	if (value.maxPages !== undefined) config.documents.maxPages = integer(value.maxPages, "documents.maxPages", 1, 1000);
	if (value.maxContentChars !== undefined) config.documents.maxContentChars = integer(value.maxContentChars, "documents.maxContentChars", 10_000, 10_000_000);
	if (value.timeoutSeconds !== undefined) config.documents.timeoutSeconds = integer(value.timeoutSeconds, "documents.timeoutSeconds", 1, 600);
	if (value.unhandled !== undefined) {
		if (value.unhandled !== "save" && value.unhandled !== "error") throw new ConfigError('documents.unhandled must be "save" or "error"');
		config.documents.unhandled = value.unhandled;
	}
	if (value.extractors !== undefined) {
		if (!Array.isArray(value.extractors) || value.extractors.length === 0) throw new ConfigError("documents.extractors must be a non-empty array");
		config.documents.extractors = value.extractors.map((entry, index) => parseExtractor(entry, config, `documents.extractors[${index}]`));
	}
	if (maxPagesSet && !config.documents.extractors.some((extractor) => config.backends[extractor.backend]?.documents?.paged)) {
		throw new ConfigError("documents.maxPages is set but no extractor is paged");
	}
}

function parseExtractor(value: unknown, config: Config, field: string): DocumentExtractor {
	if (!isObject(value)) throw new ConfigError(`${field} must be an object`);
	rejectUnknownKeys(value, ["backend", "formats", "output", "maxPages", "timeoutSeconds"], field);
	const backendName = nonEmptyString(value.backend, `${field}.backend`, false);
	const backend = requireBackend(config, backendName, "documents", `${field}.backend`);
	const formats = value.formats === undefined ? undefined : documentFormatList(value.formats, `${field}.formats`);
	if (formats) {
		const supported = backend.documents?.formats ?? [];
		const unsupported = formats.filter((format) => !supported.includes(format));
		if (unsupported.length > 0) throw new ConfigError(`${field}.formats contains formats the backend does not support: ${unsupported.join(", ")}`);
	}
	let output: "text" | "layout" | undefined;
	if (value.output !== undefined) {
		if (value.output !== "text" && value.output !== "layout") throw new ConfigError(`${field}.output must be "text" or "layout"`);
		output = value.output;
	}
	let maxPages: number | undefined;
	if (value.maxPages !== undefined) {
		maxPages = integer(value.maxPages, `${field}.maxPages`, 1, 1000);
		if (!backend.documents?.paged) throw new ConfigError(`${field}.maxPages requires a paged backend`);
	}
	const timeoutSeconds = value.timeoutSeconds === undefined ? undefined : integer(value.timeoutSeconds, `${field}.timeoutSeconds`, 1, 600);
	return {
		backend: backendName,
		...(formats ? { formats } : {}),
		...(output ? { output } : {}),
		...(maxPages !== undefined ? { maxPages } : {}),
		...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
	};
}

function parseNetwork(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("network must be an object");
	rejectUnknownKeys(value, ["proxy", "noProxy", "transport", "curl", "ssrf"], "network");
	if (value.proxy !== undefined) {
		const proxy = expandEnv(nonEmptyString(value.proxy, "network.proxy", true), "network.proxy").trim();
		if (proxy) validateProxyUrl(proxy, "network.proxy");
		config.network.proxy = proxy;
	}
	if (value.noProxy !== undefined) config.network.noProxy = stringList(value.noProxy, "network.noProxy", true).map((entry) => expandEnv(entry, "network.noProxy"));
	if (value.transport !== undefined) {
		if (value.transport !== "auto" && value.transport !== "undici" && value.transport !== "curl") {
			throw new ConfigError('network.transport must be "auto", "undici", or "curl"');
		}
		config.network.transport = value.transport;
	}
	if (value.curl !== undefined) config.network.curl = commandList(value.curl, "network.curl");
	if (value.ssrf !== undefined) {
		if (!isObject(value.ssrf)) throw new ConfigError("network.ssrf must be an object");
		rejectUnknownKeys(value.ssrf, ["allowRanges", "trustProxyDns"], "network.ssrf");
		if (value.ssrf.allowRanges !== undefined) config.network.ssrf.allowRanges = allowRanges(value.ssrf.allowRanges, "network.ssrf.allowRanges");
		if (value.ssrf.trustProxyDns !== undefined) config.network.ssrf.trustProxyDns = boolean(value.ssrf.trustProxyDns, "network.ssrf.trustProxyDns");
	}
}

function parseCache(value: unknown, config: Config): void {
	if (value === undefined) return;
	if (!isObject(value)) throw new ConfigError("cache must be an object");
	rejectUnknownKeys(value, ["dir", "retainHours", "repoRetainDays", "maxMB"], "cache");
	if (value.dir !== undefined) {
		const dir = expandEnv(nonEmptyString(value.dir, "cache.dir", true), "cache.dir");
		config.cache.dir = dir ? resolvePath(dir) : defaultCacheDir();
	}
	if (value.retainHours !== undefined) config.cache.retainHours = integer(value.retainHours, "cache.retainHours", 1, 24 * 365);
	if (value.repoRetainDays !== undefined) config.cache.repoRetainDays = integer(value.repoRetainDays, "cache.repoRetainDays", 1, 3650);
	if (value.maxMB !== undefined) {
		const maxMB = integer(value.maxMB, "cache.maxMB", 0, 10_240);
		if (maxMB !== 0 && maxMB < 64) throw new ConfigError("cache.maxMB must be 0 or at least 64");
		config.cache.maxMB = maxMB;
	}
}

function parseAuthProfile(name: string, value: unknown): AuthProfile {
	if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
		throw new ConfigError(`auth profile name ${JSON.stringify(name)} must start with a letter and use only letters, numbers, underscores, or hyphens`);
	}
	if (!isObject(value)) throw new ConfigError(`fetch.auth.${name} must be an object`);
	rejectUnknownKeys(value, ["hosts", "headers", "cache"], `fetch.auth.${name}`);
	const hosts = stringList(value.hosts, `fetch.auth.${name}.hosts`, false).map(normalizeHostname);
	if (!isObject(value.headers)) throw new ConfigError(`fetch.auth.${name}.headers must be an object`);
	const headers: Record<string, string> = {};
	for (const [header, headerValue] of Object.entries(value.headers)) {
		if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header)) throw new ConfigError(`fetch.auth.${name}.headers has an invalid header name: ${JSON.stringify(header)}`);
		const expanded = expandEnv(nonEmptyString(headerValue, `fetch.auth.${name}.headers.${header}`, false), `fetch.auth.${name}.headers.${header}`);
		if (/[\r\n]/.test(expanded)) throw new ConfigError(`fetch.auth.${name}.headers.${header} must not contain a newline`);
		headers[header] = expanded;
	}
	if (Object.keys(headers).length === 0) throw new ConfigError(`fetch.auth.${name}.headers must not be empty`);
	let cache: AuthProfile["cache"] = "off";
	if (value.cache !== undefined) {
		if (value.cache !== "off" && value.cache !== "session") throw new ConfigError(`fetch.auth.${name}.cache must be "off" or "session"`);
		cache = value.cache;
	}
	return { name, hosts, headers, cache };
}

export function effectiveInlineLimit(config: Config, feature: "search" | "fetch"): number {
	return config[feature].maxInlineContentChars ?? config.maxInlineContentChars;
}

export function effectiveContentLimit(config: Config, feature: "fetch" | "documents"): number {
	return config[feature].maxContentChars ?? config.maxContentChars;
}

export function backend(config: Config, name: string): ResolvedBackend {
	const value = config.backends[name];
	if (!value) throw new Error(`Unknown backend "${name}"`);
	return value;
}

function requireBackend(config: Config, name: string, capability: Capability, field: string): ResolvedBackend {
	const value = config.backends[name];
	if (!value) throw new ConfigError(`${field} references unknown backend "${name}"`);
	if (!value.capabilities.includes(capability)) {
		throw new ConfigError(`${field} references "${name}", but its adapter does not support ${capability}`);
	}
	return value;
}

function backendNameList(value: unknown, field: string): string[] {
	if (!Array.isArray(value)) throw new ConfigError(`${field} must be an array`);
	const result: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || !entry.trim()) throw new ConfigError(`${field} must contain non-empty strings`);
		const name = entry.trim();
		if (!configName(name)) throw new ConfigError(`${field} contains an invalid backend name: ${JSON.stringify(name)}`);
		if (result.includes(name)) throw new ConfigError(`${field} contains a duplicate: ${name}`);
		result.push(name);
	}
	return result;
}

function configName(value: string): boolean {
	return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value);
}

function capabilityList(value: unknown, field: string): Capability[] {
	const list = stringList(value, field, false);
	const result: Capability[] = [];
	for (const entry of list) {
		if (!CAPABILITIES.includes(entry as Capability)) throw new ConfigError(`${field} contains an unknown capability: ${entry}`);
		if (result.includes(entry as Capability)) throw new ConfigError(`${field} contains a duplicate: ${entry}`);
		result.push(entry as Capability);
	}
	return result;
}

function documentFormatList(value: unknown, field: string): DocumentFormat[] {
	const list = stringList(value, field, false);
	const result: DocumentFormat[] = [];
	for (const entry of list) {
		if (!DOCUMENT_FORMATS.includes(entry as DocumentFormat)) throw new ConfigError(`${field} contains an unknown format: ${entry}`);
		if (result.includes(entry as DocumentFormat)) throw new ConfigError(`${field} contains a duplicate: ${entry}`);
		result.push(entry as DocumentFormat);
	}
	return result;
}

function hostList(value: unknown, field: string): string[] {
	const list = stringList(value, field, false);
	for (const host of list) {
		if (!/^[A-Za-z0-9.*_-]+$/.test(host) || host.startsWith(".") || host.endsWith(".")) {
			throw new ConfigError(`${field} contains an invalid host: ${JSON.stringify(host)}`);
		}
	}
	return list;
}

function repoLayout(value: unknown, field: string): RepoLayout {
	if (typeof value !== "string" || !REPO_LAYOUTS.includes(value as RepoLayout)) {
		throw new ConfigError(`${field} must be one of: ${REPO_LAYOUTS.join(", ")}`);
	}
	return value as RepoLayout;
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
	if (!Array.isArray(value) || value.length === 0) throw new ConfigError(`${field} must be a non-empty array`);
	return value.map((entry, index) => nonEmptyString(entry, `${field}[${index}]`, false));
}

function allowRanges(value: unknown, field: string): string[] {
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) throw new ConfigError(`${field} must be an array of CIDR strings`);
	const result: string[] = [];
	for (const range of value as string[]) {
		const trimmed = range.trim();
		if (trimmed === "0.0.0.0/0" || trimmed === "::/0") throw new ConfigError(`${field} must not contain 0.0.0.0/0 or ::/0`);
		if (!ipaddr.isValidCIDR(trimmed) && !ipaddr.isValid(trimmed)) throw new ConfigError(`${field} contains an invalid CIDR: ${JSON.stringify(range)}`);
		result.push(trimmed);
	}
	return result;
}

function parseAuthHost(value: string): string {
	const host = value.toLowerCase().replace(/\.$/, "");
	if (!host || host.startsWith(".") || host.endsWith(".") || /[\s\\/?:#@*]/.test(host)) throw new ConfigError(`invalid hostname in auth profile: ${JSON.stringify(value)}`);
	if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)) {
		throw new ConfigError(`invalid hostname in auth profile: ${JSON.stringify(value)}`);
	}
	return host;
}

const normalizeHostname = parseAuthHost;

function reservedHeader(value: string): boolean {
	return ["host", "content-length", "content-type"].includes(value.toLowerCase());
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

function rejectUnknownKeys(value: Record<string, unknown>, allowed: string[], field: string): void {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) throw new ConfigError(`${field} has an unknown key "${key}"`);
	}
}

function nonEmptyString(value: unknown, field: string, allowEmpty = false): string {
	if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw new ConfigError(`${field} must be a non-empty string`);
	if (/[\r\n]/.test(value)) throw new ConfigError(`${field} must not contain a newline`);
	return value.trim();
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

function trimSlash(value: string): string {
	return value.replace(/\/+$/, "");
}

export { isBackendAvailable };
