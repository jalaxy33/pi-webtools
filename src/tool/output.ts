import type { FetchItem } from "../fetch/types.ts";
import type { SearchQueryResult } from "../search/types.ts";

export function formatSearchOutput(results: SearchQueryResult[], maxChars: number): { text: string; truncated: boolean } {
	const parts: string[] = [];
	for (const result of results) {
		if (results.length > 1) parts.push(`## Query: "${result.query}"`);
		parts.push(`Provider: ${result.provider}`);
		if (result.error) {
			parts.push(`Error: ${result.error}`);
			parts.push("");
			continue;
		}
		if (result.results.length === 0) {
			parts.push("No results.");
			parts.push("");
			continue;
		}
		for (const [index, hit] of result.results.entries()) {
			const date = hit.date ? ` (${hit.date})` : "";
			parts.push(`${index + 1}. ${hit.title}${date}`);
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
		const content = item.content;
		if (available <= 0) {
			truncated = true;
			parts.push(omission(item, 0));
			parts.push("");
			continue;
		}
		if (content.length <= available) {
			parts.push("");
			parts.push(content);
			if (item.sourcePath) parts.push(`Source file: ${item.sourcePath}`);
			remaining -= header.length + content.length;
		} else {
			truncated = true;
			let shown = Math.max(0, available - 200);
			let notice = omission(item, shown);
			shown = Math.max(0, available - notice.length - 1);
			notice = omission(item, shown);
			parts.push("");
			parts.push(content.slice(0, shown).trimEnd());
			parts.push("");
			parts.push(notice);
			remaining = 0;
		}
		parts.push("");
	}

	const clipped = clip(parts.join("\n").trim(), maxChars + 500);
	return { text: clipped.text, truncated: truncated || clipped.truncated };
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
