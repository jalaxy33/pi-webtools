import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

const TBS: Record<string, string> = {
	day: "qdr:d",
	week: "qdr:w",
	month: "qdr:m",
	year: "qdr:y",
};

export const firecrawl: Provider = {
	name: "firecrawl",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "firecrawl");
		if (!apiKey && !request.config.credentials.firecrawl?.baseUrl) {
			throw new Error("Firecrawl API key is not configured");
		}
		const body: Record<string, unknown> = {
			query: request.query,
			limit: request.numResults,
			sources: ["web"],
			...(request.recency ? { tbs: TBS[request.recency] } : {}),
			...(request.domains.include.length > 0 && request.domains.exclude.length === 0 ? { includeDomains: request.domains.include } : {}),
			...(request.domains.include.length === 0 && request.domains.exclude.length > 0 ? { excludeDomains: request.domains.exclude } : {}),
		};
		const data = record(await requestJson(
			`${baseUrl}/v2/search`,
			{
				method: "POST",
				headers: { ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}), "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
			request.config.search.timeoutSeconds,
			request.signal,
			"Firecrawl",
			request.config,
		));
		if (data?.success === false) throw new Error(`Firecrawl unsuccessful: ${firstText(data.error) || "unknown error"}`);
		const payload = record(data?.data);
		const entries = Array.isArray(data?.data) ? data.data : payload?.web;
		if (!Array.isArray(entries)) throw new Error("Firecrawl returned an unexpected response shape");
		return list(entries).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url, record(item?.metadata)?.sourceURL, record(item?.metadata)?.url);
			if (!url) return [];
			return [{
				title: firstText(item?.title, record(item?.metadata)?.title) || url,
				url,
				snippet: firstText(item?.description, item?.snippet, record(item?.metadata)?.description),
			}];
		});
	},
};
