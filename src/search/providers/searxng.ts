import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

export const searxng: Provider = {
	name: "searxng",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { baseUrl } = providerConfig(request.config, "searxng");
		if (!baseUrl) throw new Error("SearXNG baseUrl is not configured");
		const params = new URLSearchParams({
			q: request.query,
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
