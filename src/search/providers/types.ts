import type { Config } from "../../platform/config.ts";
import type { ResolvedBackend } from "../../platform/backends.ts";
import type { Recency, SearchHit } from "../types.ts";

export type DomainFilter = {
	include: string[];
	exclude: string[];
};

export type ProviderRequest = {
	query: string;
	numResults: number;
	recency?: Recency;
	domains: DomainFilter;
	config: Config;
	backend: ResolvedBackend;
	signal?: AbortSignal;
};

export type SearchAdapter = {
	search(request: ProviderRequest): Promise<SearchHit[]>;
};

export function backendSettings(request: ProviderRequest): { apiKey?: string; baseUrl: string } {
	return { apiKey: request.backend.apiKey, baseUrl: request.backend.baseUrl ?? "" };
}
