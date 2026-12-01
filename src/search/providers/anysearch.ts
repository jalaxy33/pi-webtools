import type { SearchHit } from "../types.ts";
import { backendSettings, type ProviderRequest, type SearchAdapter } from "./types.ts";
import { firstText, list, queryWithDomains, record, requestJson } from "./util.ts";

export const anysearch: SearchAdapter = {
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = backendSettings(request);
		const RECENCY_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };
		const base = queryWithDomains(request.query, request.domains);
		const query = request.recency
			? `${base} after:${new Date(Date.now() - RECENCY_DAYS[request.recency]! * 86_400_000).toISOString().slice(0, 10)}`
			: base;
		const data = record(await requestJson(
			`${baseUrl}/v1/search`,
			{
				method: "POST",
				headers: {
					...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ query, max_results: Math.min(request.numResults, 10) }),
			},
			request.config.search.timeoutSeconds,
			request.signal,
			"AnySearch",
			request.config,
		));
		if (data?.code !== 0) throw new Error(`AnySearch returned error code ${String(data?.code)}`);
		const payload = record(data.data);
		if (!Array.isArray(payload?.results)) throw new Error("AnySearch returned an unexpected response shape");
		return list(payload.results).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.snippet, item?.content),
			}];
		});
	},
};
