export type Recency = "day" | "week" | "month" | "year";

export type SearchHit = {
	title: string;
	url: string;
	snippet: string;
	date?: string;
};

export type SearchQueryResult = {
	query: string;
	provider: string;
	results: SearchHit[];
	error: string | null;
};
