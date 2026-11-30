import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

export const anysearch: Provider = {
	name: "anysearch",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "anysearch");
		const data = record(await requestJson(
			`${baseUrl}/v1/search`,
			{
				method: "POST",
				headers: {
					...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ query: request.query, max_results: Math.min(request.numResults, 10) }),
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
