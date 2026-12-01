import type { SearchHit } from "../types.ts";
import { backendSettings, type ProviderRequest, type SearchAdapter } from "./types.ts";
import { firstText, list, queryWithDomains, record, requestJson } from "./util.ts";

export const searxng: SearchAdapter = {
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { baseUrl } = backendSettings(request);
		if (!baseUrl) throw new Error("SearXNG baseUrl is not configured");
		const params = new URLSearchParams({
			q: queryWithDomains(request.query, request.domains),
			format: "json",
			pageno: "1",
			safesearch: "0",
		});
		if (request.recency) params.set("time_range", request.recency);
		const data = record(await requestJson(
			`${baseUrl}/search?${params}`,
			{ headers: { "Accept": "application/json" } },
			request.config.search.timeoutSeconds,
			request.signal,
			"SearXNG",
			request.config,
		));
		if (!Array.isArray(data?.results)) throw new Error("SearXNG returned an unexpected response shape");
		return list(data.results).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			const date = firstText(item?.publishedDate);
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.content),
				...(date ? { date } : {}),
			}];
		});
	},
};
