export type Capability = "search" | "fetch" | "documents" | "repos";

export type DocumentFormat =
	| "pdf"
	| "doc"
	| "docx"
	| "ppt"
	| "pptx"
	| "xls"
	| "xlsx"
	| "epub"
	| "mobi"
	| "image";

export const DOCUMENT_FORMATS: DocumentFormat[] = [
	"pdf",
	"doc",
	"docx",
	"ppt",
	"pptx",
	"xls",
	"xlsx",
	"epub",
	"mobi",
	"image",
];

export type RepoLayout = "auto" | "github" | "gitlab" | "bitbucket" | "gitea" | "generic";

export type CommandSettings = {
	argv: string[];
	provides: Capability[];
	formats?: DocumentFormat[];
	paged?: boolean;
	hosts?: string[];
};

export type HttpSettings = {
	provides: Capability[];
	paths?: Partial<Record<Capability, string>>;
	auth?: { header: string; value: string };
	headers?: Record<string, string>;
	formats?: DocumentFormat[];
	paged?: boolean;
	hosts?: string[];
};

export type BackendEntry = {
	inherit?: string;
	apiKey?: string;
	baseUrl?: string;
	command?: CommandSettings;
	http?: HttpSettings;
	hosts?: string[];
	layout?: RepoLayout;
};

export type ResolvedBackend = {
	name: string;
	adapter: string;
	apiKey?: string;
	baseUrl?: string;
	configuredBaseUrl?: boolean;
	command?: CommandSettings;
	http?: HttpSettings;
	capabilities: Capability[];
	documents?: { formats: DocumentFormat[]; paged: boolean };
	repos?: { hosts: string[]; layout: RepoLayout };
};

type Availability = "apiKey" | "baseUrl" | "optional" | "apiKeyOrBaseUrl";

type BuiltinMeta = {
	capabilities: Capability[];
	env?: string;
	baseUrl?: string;
	availability: Availability;
	documents?: { formats: DocumentFormat[]; paged: boolean };
	repos?: { hosts: string[]; layout: RepoLayout };
};

const GIT_HOSTS = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com"];

export const BUILTINS: Record<string, BuiltinMeta> = {
	tavily: { capabilities: ["search"], env: "TAVILY_API_KEY", baseUrl: "https://api.tavily.com", availability: "apiKey" },
	exa: { capabilities: ["search"], env: "EXA_API_KEY", baseUrl: "https://api.exa.ai", availability: "apiKey" },
	firecrawl: { capabilities: ["search", "fetch"], env: "FIRECRAWL_API_KEY", baseUrl: "https://api.firecrawl.dev", availability: "apiKeyOrBaseUrl" },
	brave: { capabilities: ["search"], env: "BRAVE_API_KEY", baseUrl: "https://api.search.brave.com", availability: "apiKey" },
	searxng: { capabilities: ["search"], env: "SEARXNG_BASE_URL", availability: "baseUrl" },
	deepseek: {
		capabilities: ["search", "documents"],
		env: "DEEPSEEK_API_KEY",
		baseUrl: "https://api.deepseek.com",
		availability: "apiKey",
		documents: { formats: ["pdf", "doc", "docx", "ppt", "pptx", "image"], paged: true },
	},
	anysearch: { capabilities: ["search"], env: "ANYSEARCH_API_KEY", baseUrl: "https://api.anysearch.com", availability: "optional" },
	jina: { capabilities: ["fetch"], availability: "optional" },
	local: { capabilities: ["fetch"], availability: "optional" },
	unpdf: { capabilities: ["documents"], availability: "optional", documents: { formats: ["pdf"], paged: true } },
	git: {
		capabilities: ["repos"],
		availability: "optional",
		repos: { hosts: GIT_HOSTS, layout: "auto" },
	},
};

export const BUILTIN_NAMES = Object.keys(BUILTINS);

export const DEFAULT_SEARCH_ENGINES = ["firecrawl", "tavily", "exa"];
export const DEFAULT_FETCH_BACKENDS = ["local", "jina", "firecrawl"];
export const DEFAULT_REPOS_BACKENDS = ["git"];
export const DEFAULT_DOCUMENT_EXTRACTORS = [{ backend: "unpdf" }];

export class BackendError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "BackendError";
	}
}

export function resolveBackends(entries: Record<string, BackendEntry>): Record<string, ResolvedBackend> {
	const resolved = new Map<string, ResolvedBackend>();
	const resolving = new Set<string>();

	function resolve(name: string): ResolvedBackend {
		const cached = resolved.get(name);
		if (cached) return cached;
		if (resolving.has(name)) throw new BackendError(`backend inheritance cycle at "${name}"`);
		resolving.add(name);
		try {
			const entry = entries[name];
			const value = entry ? resolveEntry(name, entry) : implicitBackend(name);
			if (!value) throw new BackendError(`unknown backend "${name}"`);
			validateBackend(value, name);
			resolved.set(name, value);
			return value;
		} finally {
			resolving.delete(name);
		}
	}

	function resolveEntry(name: string, entry: BackendEntry): ResolvedBackend {
		if (entry.inherit) {
			const base = cloneBackend(resolve(entry.inherit));
			base.name = name;
			applyOverrides(base, entry, name);
			return base;
		}
		if (BUILTINS[name]) {
			const base = implicitBackend(name)!;
			applyOverrides(base, entry, name);
			return base;
		}
		if (entry.command) {
			if (entry.http) throw new BackendError(`backend "${name}" cannot define both command and http`);
			return {
				name,
				adapter: "command",
				capabilities: unique(entry.command.provides),
				command: cloneCommand(entry.command),
				...(entry.command.provides.includes("documents") ? { documents: commandDocuments(entry.command, name) } : {}),
				...(entry.command.provides.includes("repos") ? { repos: commandRepos(entry.command, name) } : {}),
			};
		}
		if (entry.http) {
			if (!entry.baseUrl) throw new BackendError(`backend "${name}" needs baseUrl`);
			return {
				name,
				adapter: "http",
				apiKey: entry.apiKey,
				baseUrl: entry.baseUrl,
				configuredBaseUrl: true,
				http: cloneHttp(entry.http),
				capabilities: unique(entry.http.provides),
				...(entry.http.provides.includes("documents") ? { documents: httpDocuments(entry.http, name) } : {}),
				...(entry.http.provides.includes("repos") ? { repos: httpRepos(entry.http, name) } : {}),
			};
		}
		throw new BackendError(`backend "${name}" needs inherit, command, or http`);
	}

	for (const name of BUILTIN_NAMES) resolve(name);
	for (const name of Object.keys(entries)) resolve(name);
	return Object.fromEntries(resolved);
}

function implicitBackend(name: string): ResolvedBackend | null {
	const meta = BUILTINS[name];
	if (!meta) return null;
	const envName = meta.env ?? "";
	const envApiKey = envName.endsWith("_API_KEY") ? process.env[envName] : undefined;
	const envBaseUrl = envName.endsWith("_BASE_URL") ? process.env[envName] : undefined;
	const baseUrl = envBaseUrl || meta.baseUrl;
	return {
		name,
		adapter: name,
		...(envApiKey ? { apiKey: envApiKey } : {}),
		...(baseUrl ? { baseUrl } : {}),
		configuredBaseUrl: Boolean(envBaseUrl),
		capabilities: [...meta.capabilities],
		...(meta.documents ? { documents: { ...meta.documents, formats: [...meta.documents.formats] } } : {}),
		...(meta.repos ? { repos: { ...meta.repos, hosts: [...meta.repos.hosts] } } : {}),
	};
}

function applyOverrides(base: ResolvedBackend, entry: BackendEntry, name: string): void {
	if (entry.apiKey !== undefined) base.apiKey = entry.apiKey;
	if (entry.baseUrl !== undefined) {
		base.baseUrl = entry.baseUrl;
		base.configuredBaseUrl = true;
	}
	if (entry.hosts !== undefined) {
		if (!base.repos) throw new BackendError(`backend "${name}" does not accept hosts`);
		base.repos.hosts = [...entry.hosts];
	}
	if (entry.layout !== undefined) {
		if (!base.repos) throw new BackendError(`backend "${name}" does not accept layout`);
		base.repos.layout = entry.layout;
	}
	if (entry.command) {
		if (base.adapter !== "command") throw new BackendError(`backend "${name}" can only override command settings on a command backend`);
		const next = mergeCommand(base.command!, entry.command, name);
		base.command = next;
		base.capabilities = unique(entry.command.provides ?? base.capabilities);
		if (base.capabilities.includes("documents")) base.documents = commandDocuments(next, name);
		if (base.capabilities.includes("repos")) base.repos = commandRepos(next, name);
	}
	if (entry.http) {
		if (base.adapter !== "http") throw new BackendError(`backend "${name}" can only override http settings on an http backend`);
		const next = mergeHttp(base.http!, entry.http, name);
		base.http = next;
		base.capabilities = unique(entry.http.provides ?? base.capabilities);
		if (base.capabilities.includes("documents")) base.documents = httpDocuments(next, name);
		if (base.capabilities.includes("repos")) base.repos = httpRepos(next, name);
	}
}

function validateBackend(backend: ResolvedBackend, name: string): void {
	if (backend.adapter === "command") {
		if (!backend.command || backend.command.argv.length === 0) throw new BackendError(`backend "${name}" needs a non-empty command.argv`);
		if (backend.apiKey !== undefined || backend.baseUrl !== undefined) throw new BackendError(`backend "${name}": command backends do not accept apiKey or baseUrl`);
	}
	if (backend.adapter === "http") {
		if (!backend.baseUrl) throw new BackendError(`backend "${name}" needs baseUrl`);
		if (!backend.http) throw new BackendError(`backend "${name}" needs http settings`);
		if (backend.http.auth && !backend.apiKey) throw new BackendError(`backend "${name}" needs apiKey for http.auth`);
		validateHttpAuth(backend.http, name);
	}
	const custom = backend.command ?? backend.http;
	if (custom) {
		if (custom.paged && !backend.capabilities.includes("documents")) throw new BackendError(`backend "${name}" sets paged without the documents capability`);
		if (custom.formats && !backend.capabilities.includes("documents")) throw new BackendError(`backend "${name}" sets formats without the documents capability`);
		if (custom.hosts && !backend.capabilities.includes("repos")) throw new BackendError(`backend "${name}" sets hosts without the repos capability`);
	}
	if (backend.documents) {
		if (!backend.capabilities.includes("documents")) throw new BackendError(`backend "${name}" declares documents settings without the documents capability`);
		if (backend.documents.formats.length === 0) throw new BackendError(`backend "${name}" needs at least one document format`);
	}
	if (backend.repos) {
		if (!backend.capabilities.includes("repos")) throw new BackendError(`backend "${name}" declares repos settings without the repos capability`);
		if (backend.repos.hosts.length === 0) throw new BackendError(`backend "${name}" needs at least one repos host`);
	}
}

function validateHttpAuth(http: HttpSettings, name: string): void {
	const auth = http.auth;
	if (!auth) return;
	if (!auth.header || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(auth.header)) {
		throw new BackendError(`backend "${name}" has an invalid http.auth.header`);
	}
	if (/[\r\n]/.test(auth.value)) throw new BackendError(`backend "${name}" http.auth.value must not contain a newline`);
	const count = (auth.value.match(/\{\{apiKey\}\}/g) ?? []).length;
	if (count !== 1) throw new BackendError(`backend "${name}" http.auth.value must contain exactly one {{apiKey}}`);
	const unknown = auth.value.match(/\{\{(?!apiKey\}\})[^}]*\}\}/);
	if (unknown) throw new BackendError(`backend "${name}" http.auth.value contains an unknown placeholder: ${unknown[0]}`);
}

function commandDocuments(command: CommandSettings, name: string): { formats: DocumentFormat[]; paged: boolean } {
	if (!command.formats || command.formats.length === 0) throw new BackendError(`backend "${name}" needs command.formats for documents`);
	return { formats: [...command.formats], paged: command.paged === true };
}

function httpDocuments(http: HttpSettings, name: string): { formats: DocumentFormat[]; paged: boolean } {
	if (!http.formats || http.formats.length === 0) throw new BackendError(`backend "${name}" needs http.formats for documents`);
	return { formats: [...http.formats], paged: http.paged === true };
}

function commandRepos(command: CommandSettings, name: string): { hosts: string[]; layout: RepoLayout } {
	if (!command.hosts || command.hosts.length === 0) throw new BackendError(`backend "${name}" needs command.hosts for repos`);
	return { hosts: [...command.hosts], layout: "generic" };
}

function httpRepos(http: HttpSettings, name: string): { hosts: string[]; layout: RepoLayout } {
	if (!http.hosts || http.hosts.length === 0) throw new BackendError(`backend "${name}" needs http.hosts for repos`);
	return { hosts: [...http.hosts], layout: "generic" };
}

function mergeCommand(base: CommandSettings, next: CommandSettings, name: string): CommandSettings {
	const provides = next.provides ?? base.provides;
	if (provides.join(",") !== base.provides.join(",")) throw new BackendError(`backend "${name}" cannot change capabilities while inheriting`);
	return {
		...base,
		...next,
		provides: [...provides],
		argv: next.argv ? [...next.argv] : [...base.argv],
		...(base.formats || next.formats ? { formats: [...(next.formats ?? base.formats!)] } : {}),
		...(base.hosts || next.hosts ? { hosts: [...(next.hosts ?? base.hosts!)] } : {}),
	};
}

function mergeHttp(base: HttpSettings, next: HttpSettings, name: string): HttpSettings {
	const provides = next.provides ?? base.provides;
	if (provides.join(",") !== base.provides.join(",")) throw new BackendError(`backend "${name}" cannot change capabilities while inheriting`);
	return {
		...base,
		...next,
		provides: [...provides],
		...(base.paths || next.paths ? { paths: { ...base.paths, ...next.paths } } : {}),
		...(base.headers || next.headers ? { headers: { ...base.headers, ...next.headers } } : {}),
		...(base.auth || next.auth ? { auth: { ...base.auth, ...next.auth } as HttpSettings["auth"] } : {}),
		...(base.formats || next.formats ? { formats: [...(next.formats ?? base.formats!)] } : {}),
		...(base.hosts || next.hosts ? { hosts: [...(next.hosts ?? base.hosts!)] } : {}),
	};
}

function cloneBackend(backend: ResolvedBackend): ResolvedBackend {
	return {
		...backend,
		capabilities: [...backend.capabilities],
		...(backend.documents ? { documents: { ...backend.documents, formats: [...backend.documents.formats] } } : {}),
		...(backend.repos ? { repos: { ...backend.repos, hosts: [...backend.repos.hosts] } } : {}),
		...(backend.command ? { command: cloneCommand(backend.command) } : {}),
		...(backend.http ? { http: cloneHttp(backend.http) } : {}),
	};
}

function cloneCommand(command: CommandSettings): CommandSettings {
	return {
		...command,
		argv: [...command.argv],
		provides: [...command.provides],
		...(command.formats ? { formats: [...command.formats] } : {}),
		...(command.hosts ? { hosts: [...command.hosts] } : {}),
	};
}

function cloneHttp(http: HttpSettings): HttpSettings {
	return {
		...http,
		provides: [...http.provides],
		...(http.paths ? { paths: { ...http.paths } } : {}),
		...(http.headers ? { headers: { ...http.headers } } : {}),
		...(http.auth ? { auth: { ...http.auth } } : {}),
		...(http.formats ? { formats: [...http.formats] } : {}),
		...(http.hosts ? { hosts: [...http.hosts] } : {}),
	};
}

function unique<T>(values: T[]): T[] {
	return values.filter((value, index) => values.indexOf(value) === index);
}

export function isBackendAvailable(backend: ResolvedBackend): boolean {
	const meta = BUILTINS[backend.adapter];
	if (!meta) return true;
	switch (meta.availability) {
		case "optional": return true;
		case "apiKey": return Boolean(backend.apiKey);
		case "baseUrl": return Boolean(backend.baseUrl);
		case "apiKeyOrBaseUrl": return Boolean(backend.apiKey || backend.configuredBaseUrl);
	}
}

export function backendSupports(backend: ResolvedBackend, capability: Capability): boolean {
	return backend.capabilities.includes(capability);
}

export function defaultPath(capability: Capability): string {
	switch (capability) {
		case "search": return "/search";
		case "fetch": return "/fetch";
		case "documents": return "/documents";
		case "repos": return "/repos";
	}
}
