import type { Config } from "../../platform/config.ts";
import type { ProviderName } from "../../platform/providers.ts";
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
	signal?: AbortSignal;
};

export type Provider = {
	name: ProviderName;
	search(request: ProviderRequest): Promise<SearchHit[]>;
};
