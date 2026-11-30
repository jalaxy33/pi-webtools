import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

const DAYS: Record<string, number> = {
	day: 1,
	week: 7,
	month: 30,
	year: 365,
};

export const exa: Provider = {
	name: "exa",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "exa");
		if (!apiKey) throw new Error("Exa API key is not configured");
		const body: Record<string, unknown> = {
			query: request.query,
			numResults: request.numResults,
			type: "auto",
			contents: { text: { maxCharacters: 1000 } },
			...(request.domains.include.length > 0 ? { includeDomains: request.domains.include } : {}),
			...(request.domains.exclude.length > 0 ? { excludeDomains: request.domains.exclude } : {}),
			...(request.recency ? { startPublishedDate: new Date(Date.now() - DAYS[request.recency]! * 86_400_000).toISOString() } : {}),
		};
		const data = record(await requestJson(
			`${baseUrl}/search`,
			{
				method: "POST",
				headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
			request.config.search.timeoutSeconds,
			request.signal,
			"Exa",
			request.config,
		));
		if (!Array.isArray(data?.results)) throw new Error("Exa returned an unexpected response shape");
		return list(data.results).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			const date = firstText(item?.publishedDate);
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.text, item?.summary),
				...(date ? { date } : {}),
			}];
		});
	},
};
