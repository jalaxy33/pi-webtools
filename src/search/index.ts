import { configPath, type Config } from "../platform/config.ts";
import {
	DEFAULT_SEARCH_ENGINES,
	isBackendAvailable,
	type ResolvedBackend,
} from "../platform/backends.ts";
import { callRemote, isRemoteBackend } from "../backends/index.ts";
import { pruneCache } from "../platform/cache.ts";
import { searchHits } from "../backends/protocol.ts";
import { mapLimit } from "../shared/async.ts";
import { messageOf } from "../shared/error.ts";
import { anysearch } from "./providers/anysearch.ts";
import { brave } from "./providers/brave.ts";
import { deepseek } from "./providers/deepseek.ts";
import { exa } from "./providers/exa.ts";
import { firecrawl } from "./providers/firecrawl.ts";
import { searxng } from "./providers/searxng.ts";
import { tavily } from "./providers/tavily.ts";
import type { SearchAdapter } from "./providers/types.ts";
import type { Recency, SearchHit, SearchQueryResult } from "./types.ts";

const ADAPTERS: Record<string, SearchAdapter> = {
	brave,
	tavily,
	exa,
	firecrawl,
	searxng,
	deepseek,
	anysearch,
};

export type SearchParams = {
	query?: string;
	queries?: string[];
	numResults?: number;
	recency?: Recency;
	domainFilter?: string[];
	provider?: string;
};

type Route = {
	attempts: ResolvedBackend[];
	multi: boolean;
};

export async function searchWeb(queries: string[], params: SearchParams, config: Config, signal?: AbortSignal): Promise<SearchQueryResult[]> {
	await pruneCache(config).catch(() => {});
	const numResults = clamp(params.numResults ?? config.search.numResults, 1, 20);
	const domains = parseDomainFilter(params.domainFilter);
	const route = resolveRoute(params.provider, config);
	if (!route) {
		const message = `No search backend is available. Set an API key (for example TAVILY_API_KEY) or configure search.engines in ${configPath()}.`;
		return queries.map((query) => ({ query, providers: [], results: [], errors: [{ provider: "none", error: message }] }));
	}

	return mapLimit(queries, 3, async (query): Promise<SearchQueryResult> => {
		if (signal?.aborted) return aborted(query);
		if (route.multi) return searchMany(query, numResults, params.recency, domains, route.attempts, config, signal);

		const errors: Array<{ provider: string; error: string }> = [];
		for (const backend of route.attempts) {
			if (signal?.aborted) return aborted(query);
			try {
				const hits = await invokeSearch(backend, query, numResults, params.recency, domains, config, signal);
				const results = normalizeHits(hits, domains, numResults, config.search.maxSnippetChars, backend.name);
				if (results.length > 0) return { query, providers: [backend.name], results, errors };
				errors.push({ provider: backend.name, error: "no results" });
			} catch (error) {
				if (signal?.aborted) return aborted(query);
				errors.push({ provider: backend.name, error: messageOf(error) });
			}
		}
		return { query, providers: [], results: [], errors };
	});
}

async function searchMany(
	query: string,
	numResults: number,
	recency: Recency | undefined,
	domains: DomainFilter,
	backends: ResolvedBackend[],
	config: Config,
	signal: AbortSignal | undefined,
): Promise<SearchQueryResult> {
	const settled = await Promise.allSettled(backends.map(async (backend) => {
		const hits = await invokeSearch(backend, query, numResults, recency, domains, config, signal);
		return { backend, hits };
	}));
	const errors: Array<{ provider: string; error: string }> = [];
	const merged: Array<SearchHit & { provider: string }> = [];
	const seen = new Set<string>();
	for (const [index, outcome] of settled.entries()) {
		const backend = backends[index]!;
		if (outcome.status === "rejected") {
			errors.push({ provider: backend.name, error: messageOf(outcome.reason) });
			continue;
		}
		const results = normalizeHits(outcome.value.hits, domains, numResults, config.search.maxSnippetChars, backend.name);
		if (results.length === 0) {
			errors.push({ provider: backend.name, error: "no results" });
			continue;
		}
		for (const hit of results) {
			if (seen.has(hit.url)) continue;
			seen.add(hit.url);
			merged.push(hit);
		}
	}
	const providers = [...new Set(merged.map((hit) => hit.provider))];
	return { query, providers, results: merged, errors };
}

async function invokeSearch(
	backend: ResolvedBackend,
	query: string,
	numResults: number,
	recency: Recency | undefined,
	domains: DomainFilter,
	config: Config,
	signal?: AbortSignal,
): Promise<SearchHit[]> {
	if (isRemoteBackend(backend)) {
		const data = await callRemote(backend, "search", {
			query,
			numResults,
			...(recency ? { recency } : {}),
			domains,
		}, config, { timeoutSeconds: config.search.timeoutSeconds, signal });
		return searchHits(data, `Backend ${backend.name}`);
	}
	const adapter = ADAPTERS[backend.adapter];
	if (!adapter) throw new Error(`Backend "${backend.name}" has no search implementation`);
	return adapter.search({
		query,
		numResults,
		...(recency ? { recency } : {}),
		domains,
		config,
		backend,
		...(signal ? { signal } : {}),
	});
}

function resolveRoute(requested: string | undefined, config: Config): Route | null {
	const explicit = requested?.trim().toLowerCase();
	if (explicit && explicit !== "auto") {
		const backend = config.backends[explicit];
		if (!backend) throw new Error(`Unknown search backend "${explicit}". Available: ${Object.keys(config.backends).join(", ")}`);
		if (!backend.capabilities.includes("search")) throw new Error(`Backend "${explicit}" does not support search`);
		if (!isBackendAvailable(backend)) throw new Error(`Search backend "${explicit}" is not configured`);
		return { attempts: [backend], multi: false };
	}

	const names = config.search.engines.length > 0 ? config.search.engines : DEFAULT_SEARCH_ENGINES;
	const attempts: ResolvedBackend[] = [];
	for (const name of names) {
		const backend = config.backends[name];
		if (backend && backend.capabilities.includes("search") && isBackendAvailable(backend)) attempts.push(backend);
	}
	if (attempts.length === 0) return null;
	return { attempts, multi: config.search.multiEngine };
}

function normalizeHits(
	hits: SearchHit[],
	domains: DomainFilter,
	numResults: number,
	maxSnippetChars: number,
	provider: string,
): Array<SearchHit & { provider: string }> {
	const seen = new Set<string>();
	const results: Array<SearchHit & { provider: string }> = [];
	for (const hit of hits) {
		let url: URL;
		try {
			url = new URL(hit.url);
		} catch {
			continue;
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") continue;
		if (!passesDomainFilter(url.hostname, domains)) continue;
		const href = url.href;
		if (seen.has(href)) continue;
		seen.add(href);
		const snippet = hit.snippet.replace(/\s+/g, " ").trim().slice(0, maxSnippetChars);
		results.push({
			title: hit.title.replace(/\s+/g, " ").trim() || href,
			url: href,
			snippet,
			provider,
			...(hit.date ? { date: hit.date } : {}),
		});
		if (results.length >= numResults) break;
	}
	return results;
}

function aborted(query: string): SearchQueryResult {
	return { query, providers: [], results: [], errors: [{ provider: "none", error: "Aborted" }] };
}

type DomainFilter = {
	include: string[];
	exclude: string[];
};

function parseDomainFilter(values: string[] | undefined): DomainFilter {
	const include: string[] = [];
	const exclude: string[] = [];
	for (const raw of values ?? []) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const negative = trimmed.startsWith("-");
		const domain = normalizeDomain(trimmed);
		if (!domain) continue;
		const target = negative ? exclude : include;
		if (!target.includes(domain)) target.push(domain);
	}
	return { include, exclude };
}

function normalizeDomain(value: string): string {
	let domain = value.toLowerCase().replace(/^[-+]+/, "");
	domain = domain.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
	domain = domain.split("/", 1)[0] ?? "";
	domain = domain.split("?", 1)[0] ?? "";
	domain = domain.replace(/:\d+$/, "");
	domain = domain.replace(/^www\./, "");
	return /^[a-z0-9.-]+$/.test(domain) ? domain : "";
}

function passesDomainFilter(hostname: string, domains: DomainFilter): boolean {
	const host = hostname.toLowerCase().replace(/^www\./, "");
	if (domains.exclude.some((domain) => matches(host, domain))) return false;
	if (domains.include.length === 0) return true;
	return domains.include.some((domain) => matches(host, domain));
}

function matches(host: string, domain: string): boolean {
	return host === domain || host.endsWith(`.${domain}`);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, Math.floor(value)));
}
