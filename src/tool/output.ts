import type { FetchItem } from "../fetch/types.ts";
import type { SearchQueryResult } from "../search/types.ts";

export function formatSearchOutput(results: SearchQueryResult[], maxChars: number): { text: string; truncated: boolean } {
	const parts: string[] = [];
	for (const result of results) {
		if (results.length > 1) parts.push(`## Query: "${result.query}"`);
		parts.push(result.providers.length > 0 ? `Providers: ${result.providers.join(", ")}` : "Providers: none");
		for (const error of result.errors) parts.push(`Error (${error.provider}): ${error.error}`);
		if (result.results.length === 0) {
			parts.push("No results.");
			parts.push("");
			continue;
		}
		const showProvider = result.providers.length > 1;
		for (const [index, hit] of result.results.entries()) {
			const date = hit.date ? ` (${hit.date})` : "";
			const provider = showProvider ? ` [${hit.provider}]` : "";
			parts.push(`${index + 1}. ${hit.title}${date}${provider}`);
			parts.push(`   ${hit.url}`);
			if (hit.snippet) parts.push(`   ${hit.snippet}`);
		}
		parts.push("");
	}
	return clip(parts.join("\n").trim(), maxChars);
}

export function formatFetchOutput(items: FetchItem[], maxChars: number): { text: string; truncated: boolean } {
	const parts: string[] = [];
	let remaining = maxChars;
	let truncated = false;

	for (const [index, item] of items.entries()) {
		const heading = items.length > 1 ? `## ${index + 1}. ${item.title || item.url}` : `# ${item.title || item.url}`;
		const header = `${heading}\nURL: ${item.url}`;
		parts.push(header);
		if (item.error) {
			parts.push(`Error: ${item.error}`);
			parts.push("");
			continue;
		}
		const available = Math.max(0, remaining - header.length);
		if (available <= 0) {
			truncated = true;
			parts.push(omission(item, 0));
			parts.push("");
			continue;
		}
		const fitted = fitContent(item, available);
		parts.push("");
		parts.push(fitted.text);
		if (!fitted.truncated && item.sourcePath) parts.push(`Source file: ${item.sourcePath}`);
		if (fitted.truncated) {
			truncated = true;
			remaining = 0;
		} else {
			remaining -= header.length + fitted.used;
		}
		parts.push("");
	}

	const clipped = clip(parts.join("\n").trim(), maxChars + 500);
	return { text: clipped.text, truncated: truncated || clipped.truncated };
}

function fitContent(item: FetchItem, available: number): { text: string; used: number; truncated: boolean } {
	if (item.content.length <= available) return { text: item.content, used: item.content.length, truncated: false };
	let shown = Math.max(0, available - 200);
	let notice = omission(item, shown);
	shown = Math.max(0, available - notice.length - 1);
	notice = omission(item, shown);
	return { text: `${item.content.slice(0, shown).trimEnd()}\n\n${notice}`, used: available, truncated: true };
}

function omission(item: FetchItem, shown: number): string {
	const paths = [
		item.cachePath ? `Full text: ${item.cachePath}` : "",
		item.sourcePath ? `Source file: ${item.sourcePath}` : "",
	].filter(Boolean).join(" ");
	const where = paths ? ` ${paths}` : "";
	if (shown === 0) return `[Content omitted: ${item.content.length} chars.${where}]`;
	return `[Content truncated: showing ${shown} of ${item.content.length} chars.${where}]`;
}

function clip(text: string, maxChars: number): { text: string; truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	return { text: `${text.slice(0, maxChars).trimEnd()}\n\n[Output truncated at ${maxChars} characters.]`, truncated: true };
}
