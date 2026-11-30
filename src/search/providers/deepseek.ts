import { providerConfig } from "../../platform/providers.ts";
import type { SearchHit } from "../types.ts";
import type { Provider, ProviderRequest } from "./types.ts";
import { firstText, list, record, requestJson } from "./util.ts";

const MAX_QUERY_CHARS = 128;
const RECENCY_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

export const deepseek: Provider = {
	name: "deepseek",
	async search(request: ProviderRequest): Promise<SearchHit[]> {
		const { apiKey, baseUrl } = providerConfig(request.config, "deepseek");
		if (!apiKey) throw new Error("DeepSeek API key is not configured");
		const query = request.recency
			? `${request.query} after:${new Date(Date.now() - RECENCY_DAYS[request.recency]! * 86_400_000).toISOString().slice(0, 10)}`
			: request.query;
		if ([...query].length > MAX_QUERY_CHARS) {
			throw new Error(`DeepSeek accepts at most ${MAX_QUERY_CHARS} characters per query`);
		}
		const data = record(await requestJson(
			`${baseUrl}/v1/tools/search`,
			{
				method: "POST",
				headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
				body: JSON.stringify({ query, count: request.numResults }),
			},
			request.config.search.timeoutSeconds,
			request.signal,
			"DeepSeek",
			request.config,
		));
		if (!Array.isArray(data?.results)) throw new Error("DeepSeek returned an unexpected response shape");
		return list(data.results).flatMap((entry): SearchHit[] => {
			const item = record(entry);
			const url = firstText(item?.url);
			if (!url) return [];
			return [{
				title: firstText(item?.title) || url,
				url,
				snippet: firstText(item?.snippet, item?.summary),
			}];
		});
	},
};
