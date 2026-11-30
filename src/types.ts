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

export type FetchMode = "readable" | "raw";

export type FetchItem = {
	url: string;
	title: string;
	content: string;
	error: string | null;
	cachePath?: string;
	sourcePath?: string;
	mimeType?: string;
	status?: number;
};

export type Exposure = "direct" | "codemode" | "deferred";
