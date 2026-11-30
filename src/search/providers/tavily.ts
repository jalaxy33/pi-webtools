import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

export const tavily: Provider = {
	name: "tavily",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "tavily");
		if (!apiKey) throw new Error("Tavily API key is not configured");
		const body: Record<string, unknown> = {
			query: request.query,
			search_depth: "basic",
			max_results: request.numResults,
			include_answer: false,
			include_raw_content: false,
			...(request.recency ? { time_range: request.recency } : {}),
		};
		if (request.domains.include.length > 0) body.include_domains = request.domains.include;
		if (request.domains.exclude.length > 0) body.exclude_domains = request.domains.exclude;
		const data = record(await requestJson(
			`${baseUrl}/search`,
			{
				method: "POST",
				headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
			request.config.search.timeoutSeconds,
			request.signal,
			"Tavily",
			request.config,
		));
		if (!Array.isArray(data?.results)) throw new Error("Tavily returned an unexpected response shape");
		return list(data.results).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.content, item?.snippet),
			}];
		});
	},
};
