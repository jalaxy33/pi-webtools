import type { Config } from "./config.ts";

export const PROVIDERS = {
	brave: { env: "BRAVE_API_KEY", baseUrl: "https://api.search.brave.com" },
	tavily: { env: "TAVILY_API_KEY", baseUrl: "https://api.tavily.com" },
	exa: { env: "EXA_API_KEY", baseUrl: "https://api.exa.ai" },
	firecrawl: { env: "FIRECRAWL_API_KEY", baseUrl: "https://api.firecrawl.dev" },
	searxng: { env: "SEARXNG_BASE_URL", baseUrl: "" },
	deepseek: { env: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com" },
	anysearch: { env: "ANYSEARCH_API_KEY", baseUrl: "https://api.anysearch.com" },
} as const;

export type ProviderName = keyof typeof PROVIDERS;
export const PROVIDER_NAMES = Object.keys(PROVIDERS) as ProviderName[];
export const DEFAULT_PROVIDER_ORDER: ProviderName[] = ["tavily", "brave", "exa", "firecrawl", "deepseek", "searxng", "anysearch"];

export type FetchProviderName = "http" | "jina" | "firecrawl";
export const FETCH_PROVIDER_NAMES: FetchProviderName[] = ["http", "jina", "firecrawl"];

export type ProviderConfig = {
	apiKey?: string;
	baseUrl?: string;
};

export function providerConfig(config: Config, name: ProviderName): { baseUrl: string; apiKey?: string } {
	const defaultsForProvider = PROVIDERS[name];
	const configured = config.providers[name] ?? {};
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
	if (name === "searxng") return Boolean(baseUrl);
	if (name === "anysearch") return true;
	if (name === "firecrawl") return Boolean(apiKey || config.providers.firecrawl?.baseUrl);
	return Boolean(apiKey);
}

export function availableProviders(config: Config): ProviderName[] {
	return PROVIDER_NAMES.filter((name) => isProviderAvailable(config, name));
}

function trimSlash(value: string): string {
	return value.replace(/\/+$/, "");
}
