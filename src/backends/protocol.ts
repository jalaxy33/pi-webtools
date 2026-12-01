import type { Config } from "../platform/config.ts";
import type { ResolvedBackend } from "../platform/backends.ts";
import { isObject } from "../shared/object.ts";
import type { Recency, SearchHit } from "../search/types.ts";
import type { FetchItem, FetchMode } from "../fetch/types.ts";

export type Domains = { include: string[]; exclude: string[] };

export type SearchWireRequest = {
	query: string;
	numResults: number;
	recency?: Recency;
	domains: Domains;
};

export type FetchWireRequest = {
	url: string;
	mode: FetchMode;
};

export type DocumentsWireRequest = {
	filename: string;
	mimeType: string;
	output: "text" | "layout";
	maxPages?: number;
	path?: string;
};

export type ReposWireRequest = {
	url: string;
};

export type WireResponse = Record<string, unknown>;

export type CallOptions = {
	timeoutSeconds: number;
	signal?: AbortSignal;
	file?: { bytes: Uint8Array; filename: string; mimeType: string };
};

export type CallBackend = (
	backend: ResolvedBackend,
	feature: "search" | "fetch" | "documents" | "repos",
	request: unknown,
	config: Config,
	options: CallOptions,
) => Promise<unknown>;

export function assertObject(value: unknown, label: string): Record<string, unknown> {
	if (!isObject(value)) throw new Error(`${label} returned an unexpected JSON shape`);
	return value;
}

export function textField(value: unknown, label: string): string {
	if (typeof value !== "string") throw new Error(`${label} returned a non-string text field`);
	return value;
}

export function searchHits(value: unknown, label: string): SearchHit[] {
	const data = assertObject(value, label);
	if (!Array.isArray(data.results)) throw new Error(`${label} returned no results array`);
	const hits: SearchHit[] = [];
	for (const entry of data.results) {
		if (!isObject(entry)) continue;
		const url = typeof entry.url === "string" ? entry.url.trim() : "";
		if (!url) continue;
		const title = typeof entry.title === "string" ? entry.title.trim() : "";
		const snippet = typeof entry.snippet === "string" ? entry.snippet : "";
		const date = typeof entry.date === "string" ? entry.date.trim() : "";
		hits.push({ title: title || url, url, snippet, ...(date ? { date } : {}) });
	}
	return hits;
}

export function fetchItem(value: unknown, label: string, url: string): FetchItem {
	const data = assertObject(value, label);
	const content = typeof data.content === "string" ? data.content : "";
	if (!content) throw new Error(`${label} returned no content`);
	const title = typeof data.title === "string" ? data.title.trim() : "";
	const mimeType = typeof data.mimeType === "string" ? data.mimeType.trim() : undefined;
	return { url, title: title || url, content, error: null, ...(mimeType ? { mimeType } : {}) };
}

export function documentsText(value: unknown, label: string): { text: string; pages?: string[] } {
	const data = assertObject(value, label);
	if (Array.isArray(data.pages)) {
		const pages = data.pages
			.map((entry) => (isObject(entry) && typeof entry.text === "string" ? entry.text : ""))
			.filter((text) => text.trim().length > 0);
		if (pages.length === 0) throw new Error(`${label} returned no page text`);
		return { text: pages.join("\n\n"), pages };
	}
	if (typeof data.text === "string" && data.text.trim()) return { text: data.text };
	throw new Error(`${label} returned no text`);
}

export function reposItem(value: unknown, label: string, url: string): FetchItem {
	const data = assertObject(value, label);
	const content = typeof data.content === "string" ? data.content : "";
	if (!content) throw new Error(`${label} returned no content`);
	const title = typeof data.title === "string" ? data.title.trim() : "";
	const sourcePath = typeof data.sourcePath === "string" ? data.sourcePath : undefined;
	return {
		url,
		title: title || url,
		content,
		error: null,
		...(sourcePath ? { sourcePath } : {}),
	};
}
