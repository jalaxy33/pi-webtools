import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, queryWithDomains, record, requestJson } from "./util.ts";

const FRESHNESS: Record<string, string> = {
	day: "pd",
	week: "pw",
	month: "pm",
	year: "py",
};

export const brave: Provider = {
	name: "brave",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "brave");
		if (!apiKey) throw new Error("Brave API key is not configured");
		const params = new URLSearchParams({
			q: queryWithDomains(request.query, request.domains),
			count: String(Math.min(request.numResults, 20)),
			safesearch: "moderate",
			text_decorations: "false",
		});
		if (request.recency) params.set("freshness", FRESHNESS[request.recency]!);
		const data = record(await requestJson(
			`${baseUrl}/res/v1/web/search?${params}`,
			{ headers: { "X-Subscription-Token": apiKey, "Accept": "application/json" } },
			request.config.search.timeoutSeconds,
			request.signal,
			"Brave",
			request.config,
		));
		const web = record(data?.web);
		const entries = web?.results;
		if (!Array.isArray(entries)) throw new Error("Brave returned an unexpected response shape");
		return entries.flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.description),
				...(firstText(item?.age) ? { date: firstText(item?.age) } : {}),
			}];
		});
	},
};
