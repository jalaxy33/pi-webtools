import { configPath, type Config } from "../platform/config.ts";
import {
	availableProviders,
	DEFAULT_PROVIDER_ORDER,
	isProviderAvailable,
	PROVIDER_NAMES,
	type ProviderName,
} from "../platform/providers.ts";
import { anysearch } from "./providers/anysearch.ts";
import { brave } from "./providers/brave.ts";
import { deepseek } from "./providers/deepseek.ts";
import { exa } from "./providers/exa.ts";
import { firecrawl } from "./providers/firecrawl.ts";
import { searxng } from "./providers/searxng.ts";
import { tavily } from "./providers/tavily.ts";
import type { Provider } from "./providers/types.ts";
import type { Recency, SearchHit, SearchQueryResult } from "./types.ts";

const PROVIDERS: Record<ProviderName, Provider> = {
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
	attempts: ProviderName[];
	primary: ProviderName | null;
};

export async function searchWeb(queries: string[], params: SearchParams, config: Config, signal?: AbortSignal): Promise<SearchQueryResult[]> {
	const numResults = clamp(params.numResults ?? config.search.numResults, 1, 20);
	const domains = parseDomainFilter(params.domainFilter);
	const route = resolveRoute(params.provider, config);
	if (!route) {
		const message = `No search provider is configured. Set an API key (for example TAVILY_API_KEY) or search.providers in ${configPath()}. Available: ${availableProviders(config).join(", ") || "none"}`;
		return queries.map((query) => ({ query, provider: "none", results: [], error: message }));
	}

	return mapLimit(queries, 3, async (query): Promise<SearchQueryResult> => {
		const errors: string[] = [];
		let emptyProvider: ProviderName | null = null;
		for (const name of route.attempts) {
			if (signal?.aborted) return { query, provider: name, results: [], error: "Aborted" };
			try {
				const hits = await PROVIDERS[name].search({
					query,
					numResults,
					...(params.recency ? { recency: params.recency } : {}),
					domains,
					config,
					...(signal ? { signal } : {}),
				});
				const results = normalizeHits(hits, domains, numResults, config.search.maxSnippetChars);
				if (results.length > 0) return { query, provider: name, results, error: null };
				emptyProvider ??= name;
				errors.push(`${name}: no results`);
			} catch (error) {
				if (signal?.aborted) return { query, provider: name, results: [], error: "Aborted" };
				errors.push(`${name}: ${messageOf(error)}`);
			}
		}
		if (emptyProvider && errors.every((entry) => entry.endsWith(": no results"))) {
			return { query, provider: emptyProvider, results: [], error: null };
		}
		return {
			query,
			provider: emptyProvider ?? route.primary ?? route.attempts[0] ?? "none",
			results: [],
			error: errors.join("; ") || "No search provider returned results",
		};
	});
}

function resolveRoute(requested: string | undefined, config: Config): Route | null {
	const explicit = requested?.trim().toLowerCase();
	if (explicit && explicit !== "auto") {
		if (!PROVIDER_NAMES.includes(explicit as ProviderName)) {
			throw new Error(`Unknown search provider "${explicit}". Built-in providers: ${PROVIDER_NAMES.join(", ")}`);
		}
		const name = explicit as ProviderName;
		if (!isProviderAvailable(config, name)) {
			throw new Error(`Search provider "${name}" is not configured. Available: ${availableProviders(config).join(", ") || "none"}`);
		}
		return { attempts: [name], primary: name };
	}

	const configured = config.search.providers;
	const order: ProviderName[] = configured.length === 0
		? DEFAULT_PROVIDER_ORDER
		: configured[0] === "auto"
			? [...DEFAULT_PROVIDER_ORDER, ...configured.slice(1)] as ProviderName[]
			: configured as ProviderName[];
	const attempts: ProviderName[] = [];
	for (const name of order) {
		if (isProviderAvailable(config, name) && !attempts.includes(name)) attempts.push(name);
	}
	const primary = attempts[0];
	return primary ? { attempts, primary } : null;
}

function normalizeHits(hits: SearchHit[], domains: DomainFilter, numResults: number, maxSnippetChars: number): SearchHit[] {
	const seen = new Set<string>();
	const results: SearchHit[] = [];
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
			...(hit.date ? { date: hit.date } : {}),
		});
		if (results.length >= numResults) break;
	}
	return results;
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

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await run(items[index]!);
		}
	});
	await Promise.all(workers);
	return results;
}
