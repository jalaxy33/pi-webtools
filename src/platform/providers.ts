import type { Config } from "./config.ts";

type Availability = "apiKey" | "baseUrl" | "optional" | "apiKeyOrBaseUrl";

export const PROVIDERS = {
	brave: { env: "BRAVE_API_KEY", baseUrl: "https://api.search.brave.com", availability: "apiKey" },
	tavily: { env: "TAVILY_API_KEY", baseUrl: "https://api.tavily.com", availability: "apiKey" },
	exa: { env: "EXA_API_KEY", baseUrl: "https://api.exa.ai", availability: "apiKey" },
	firecrawl: { env: "FIRECRAWL_API_KEY", baseUrl: "https://api.firecrawl.dev", availability: "apiKeyOrBaseUrl" },
	searxng: { env: "SEARXNG_BASE_URL", baseUrl: "", availability: "baseUrl" },
	deepseek: { env: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com", availability: "apiKey" },
	anysearch: { env: "ANYSEARCH_API_KEY", baseUrl: "https://api.anysearch.com", availability: "optional" },
} as const satisfies Record<string, { env: string; baseUrl: string; availability: Availability }>;

export type ProviderName = keyof typeof PROVIDERS;
export const PROVIDER_NAMES = Object.keys(PROVIDERS) as ProviderName[];
export const DEFAULT_PROVIDER_ORDER: ProviderName[] = ["tavily", "brave", "exa", "firecrawl", "deepseek", "searxng", "anysearch"];

export type FetchFallbackName = "jina" | "firecrawl";
export const FETCH_FALLBACK_NAMES: FetchFallbackName[] = ["jina", "firecrawl"];

export type ProviderConfig = {
	apiKey?: string;
	baseUrl?: string;
};

export function providerConfig(config: Config, name: ProviderName): { baseUrl: string; apiKey?: string } {
	const defaultsForProvider = PROVIDERS[name];
	const configured = config.credentials[name] ?? {};
	const envName = defaultsForProvider.env;
	const apiKey = configured.apiKey ?? (envName.endsWith("_API_KEY") ? process.env[envName] : undefined);
	const envBaseUrl = envName.endsWith("_BASE_URL") ? process.env[envName] : undefined;
	const baseUrl = configured.baseUrl ?? envBaseUrl ?? defaultsForProvider.baseUrl;
	return {
		baseUrl: trimSlash(baseUrl ?? ""),
		...(apiKey ? { apiKey } : {}),
	};
}

export function isProviderAvailable(config: Config, name: ProviderName): boolean {
	const { apiKey, baseUrl } = providerConfig(config, name);
	switch (PROVIDERS[name].availability) {
		case "baseUrl": return Boolean(baseUrl);
		case "optional": return true;
		case "apiKeyOrBaseUrl": {
			const configuredBase = config.credentials[name]?.baseUrl;
			return Boolean(apiKey || (configuredBase && trimSlash(configuredBase) !== PROVIDERS[name].baseUrl));
		}
		case "apiKey": return Boolean(apiKey);
	}
}

export function availableProviders(config: Config): ProviderName[] {
	return PROVIDER_NAMES.filter((name) => isProviderAvailable(config, name));
}

function trimSlash(value: string): string {
	return value.replace(/\/+$/, "");
}
