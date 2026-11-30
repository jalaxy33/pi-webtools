import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { defaults, loadConfig, type Config } from "./src/platform/config.ts";
import { fetchContent } from "./src/fetch/index.ts";
import { formatFetchOutput, formatSearchOutput } from "./src/tool/output.ts";
import { searchWeb } from "./src/search/index.ts";
import type { FetchItem, FetchMode } from "./src/fetch/types.ts";
import type { SearchQueryResult } from "./src/search/types.ts";

const searchOutputSchema = Type.Object({
	queries: Type.Array(Type.Object({
		query: Type.String(),
		provider: Type.String(),
		results: Type.Array(Type.Object({
			title: Type.String(),
			url: Type.String(),
			snippet: Type.String(),
			date: Type.Optional(Type.String()),
		})),
		error: Type.Union([Type.String(), Type.Null()]),
	})),
});

const fetchOutputSchema = Type.Object({
	urls: Type.Array(Type.Object({
		url: Type.String(),
		title: Type.String(),
		content: Type.String(),
		error: Type.Union([Type.String(), Type.Null()]),
		cachePath: Type.Optional(Type.String()),
		sourcePath: Type.Optional(Type.String()),
		mimeType: Type.Optional(Type.String()),
		status: Type.Optional(Type.Integer()),
	})),
});

const recencySchema = Type.Union([
	Type.Literal("day"),
	Type.Literal("week"),
	Type.Literal("month"),
	Type.Literal("year"),
]);

const modeSchema = Type.Union([Type.Literal("readable"), Type.Literal("raw")]);

export default function webtools(pi: ExtensionAPI) {
	let startup: Config;
	try {
		startup = loadConfig();
	} catch (error) {
		startup = defaults();
		console.error(`pi-webtools: ${error instanceof Error ? error.message : String(error)}`);
	}

	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description: "Search the web. Returns raw titles, URLs, and snippets; no AI summary.",
		promptSnippet: "Search the web and return raw results",
		promptGuidelines: [
			"Use web_search for current versions, docs, prices, news, and other facts that may have changed; do not answer from memory.",
		],
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Search query" })),
			queries: Type.Optional(Type.Array(Type.String(), { description: "Several queries, up to 8; run three at a time" })),
			numResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Per query; default 5" })),
			recencyFilter: Type.Optional(recencySchema),
			domainFilter: Type.Optional(Type.Array(Type.String(), { description: "Domain to include, or -domain to exclude" })),
			provider: Type.Optional(Type.String({ description: "Provider name; omit for the configured default" })),
		}),
		outputSchema: searchOutputSchema,
		exposure: startup.exposure,
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<Record<string, unknown>>> {
			let config: Config;
			try {
				config = loadConfig();
			} catch (error) {
				return searchErrorResult(messageOf(error), normalizeQueries(params.query, params.queries));
			}
			const queries = normalizeQueries(params.query, params.queries);
			if (queries.length === 0) return searchErrorResult("No query provided. Use 'query' or 'queries'.", []);

			let results: SearchQueryResult[];
			try {
				results = await searchWeb(queries, {
					numResults: params.numResults,
					recency: params.recencyFilter,
					domainFilter: params.domainFilter,
					provider: params.provider,
				}, config, signal);
			} catch (error) {
				return searchErrorResult(messageOf(error), queries);
			}

			const output = formatSearchOutput(results, config.fetch.maxInlineChars);
			const errors = results.filter((result) => result.error).length;
			const allFailed = results.length > 0 && errors === results.length;
			return {
				...(allFailed ? { isError: true } : {}),
				content: [{ type: "text", text: output.text }],
				structuredContent: { queries: results },
				details: {
					queryCount: results.length,
					resultCount: results.reduce((sum, result) => sum + result.results.length, 0),
					errors,
					truncated: output.truncated,
				},
			};
		},
	});

	pi.registerTool({
		name: "fetch_content",
		label: "Fetch Content",
		description: "Fetch URLs as Markdown or raw text. Handles web pages, documents, images, and GitHub repositories; auth profiles add headers.",
		promptSnippet: "Fetch a URL, PDF, image, or GitHub repository",
		promptGuidelines: [
			"Use fetch_content to read a URL, GitHub repository, or document before answering from memory; it returns the source, not a summary.",
		],
		parameters: Type.Object({
			url: Type.Optional(Type.String({ description: "URL or GitHub repository URL" })),
			urls: Type.Optional(Type.Array(Type.String(), { description: "Several URLs, up to 10; fetched three at a time" })),
			mode: Type.Optional(modeSchema),
			auth: Type.Optional(Type.Union([Type.String(), Type.Boolean()], {
				description: "auth profile name for a login-protected page, or true for the only profile",
			})),
		}),
		outputSchema: fetchOutputSchema,
		exposure: startup.exposure,
		async execute(_toolCallId, params, signal): Promise<AgentToolResult<Record<string, unknown>>> {
			let config: Config;
			try {
				config = loadConfig();
			} catch (error) {
				return fetchErrorResult(messageOf(error), normalizeUrls(params.url, params.urls));
			}
			const urls = normalizeUrls(params.url, params.urls);
			if (urls.length === 0) return fetchErrorResult("No URL provided. Use 'url' or 'urls'.", []);
			const mode: FetchMode = params.mode ?? "readable";

			let items: FetchItem[];
			try {
				items = await fetchContent(urls, mode, config, signal, params.auth);
			} catch (error) {
				return fetchErrorResult(messageOf(error), urls);
			}
			const output = formatFetchOutput(items, config.fetch.maxInlineChars);
			const allFailed = items.length > 0 && items.every((item) => item.error);
			return {
				...(allFailed ? { isError: true } : {}),
				content: [{ type: "text", text: output.text }],
				structuredContent: { urls: items satisfies FetchItem[] },
				details: {
					urlCount: items.length,
					successful: items.filter((item) => !item.error).length,
					errors: items.filter((item) => item.error).length,
					mode,
					truncated: output.truncated,
				},
			};
		},
	});

	if (startup.exposure === "deferred") {
		pi.on("before_agent_start", (event) => {
			const active = pi.getActiveTools();
			if (!active.includes("codemode") && !active.includes("tool_search")) return;
			if (!event.systemPromptOptions.sections) return;
			event.systemPromptOptions.sections.web_access = active.includes("codemode")
				? "Web access through codemode: tools.web_search({ query }), tools.fetch_content({ url })."
				: "Web tools are not declared. Load web_search or fetch_content with tool_search before using them.";
		});
	}
}

function normalizeQueries(query: unknown, queries: unknown): string[] {
	const raw: string[] = [];
	if (Array.isArray(queries)) {
		for (const value of queries) if (typeof value === "string") raw.push(...expandQuery(value));
	} else if (typeof query === "string") {
		raw.push(...expandQuery(query));
	}
	const result: string[] = [];
	for (const value of raw) {
		const trimmed = value.trim();
		if (trimmed && !result.includes(trimmed)) result.push(trimmed);
		if (result.length >= 8) break;
	}
	return result;
}

function expandQuery(value: string): string[] {
	const trimmed = value.trim();
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) return parsed;
		} catch {
			// A literal bracketed query is valid too.
		}
	}
	return [value];
}

function normalizeUrls(url: unknown, urls: unknown): string[] {
	const raw: string[] = [];
	if (Array.isArray(urls)) {
		for (const value of urls) if (typeof value === "string") raw.push(value);
	} else if (typeof url === "string") {
		raw.push(url);
	}
	const result: string[] = [];
	for (const value of raw) {
		const trimmed = value.trim();
		if (trimmed && !result.includes(trimmed)) result.push(trimmed);
		if (result.length >= 10) break;
	}
	return result;
}

function searchErrorResult(message: string, queries: string[]) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: `Error: ${message}` }],
		structuredContent: {
			queries: queries.map((query): SearchQueryResult => ({ query, provider: "none", results: [], error: message })),
		},
		details: { error: message },
	};
}

function fetchErrorResult(message: string, urls: string[]) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: `Error: ${message}` }],
		structuredContent: {
			urls: urls.map((url): FetchItem => ({ url, title: "", content: "", error: message })),
		},
		details: { error: message },
	};
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
