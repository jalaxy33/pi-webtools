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
