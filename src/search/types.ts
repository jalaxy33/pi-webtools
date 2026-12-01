export type Recency = "day" | "week" | "month" | "year";

export type SearchHit = {
	title: string;
	url: string;
	snippet: string;
	date?: string;
};

export type SearchQueryResult = {
	query: string;
	providers: string[];
	results: Array<SearchHit & { provider: string }>;
	errors: Array<{ provider: string; error: string }>;
};
