import type { Config } from "../platform/config.ts";
import type { ResolvedBackend } from "../platform/backends.ts";
import { saveText } from "../platform/cache.ts";
import { fetchRemote } from "../platform/net.ts";
import { fetchWithTransport } from "../platform/transport.ts";
import { redact, titleFromText } from "../shared/text.ts";
import type { FetchItem } from "./types.ts";

export async function fetchViaJina(url: string, config: Config, signal: AbortSignal | undefined, maxChars: number): Promise<FetchItem | null> {
	const response = await fetchRemote(`https://r.jina.ai/${url}`, config, {
		signal,
		headers: { "X-Return-Format": "markdown", "Accept": "text/plain" },
	});
	if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
	const title = response.text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? "";
	const marker = response.text.indexOf("Markdown Content:");
	const raw = (marker >= 0 ? response.text.slice(marker + "Markdown Content:".length) : response.text).trim();
	const content = capText(raw, maxChars);
	if (!content) return null;
	const cachePath = await saveText(config, "pages", url, content, "md");
	return {
		url,
		title: title || titleFromText(content, url),
		content,
		error: null,
		mimeType: "text/markdown",
		status: response.status,
		...(cachePath ? { cachePath } : {}),
	};
}

export async function fetchViaFirecrawl(
	url: string,
	backend: ResolvedBackend,
	config: Config,
	signal: AbortSignal | undefined,
	maxChars: number,
): Promise<FetchItem | null> {
	const apiKey = backend.apiKey;
	const baseUrl = backend.baseUrl ?? "";
	const timeout = AbortSignal.timeout(config.fetch.timeoutSeconds * 1000);
	const response = await fetchWithTransport(`${baseUrl}/v2/scrape`, {
		method: "POST",
		headers: {
			...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	}, config);
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(`Firecrawl error ${response.status}: ${redact(body.slice(0, 300), apiKey)}`);
	}
	const data = await response.json() as { success?: boolean; data?: { markdown?: unknown; metadata?: { title?: unknown } }; error?: unknown };
	if (data.success === false) throw new Error(`Firecrawl unsuccessful: ${redact(String(data.error ?? "unknown error"), apiKey)}`);
	const raw = typeof data.data?.markdown === "string" ? data.data.markdown.trim() : "";
	const content = capText(raw, maxChars);
	if (!content) return null;
	const title = typeof data.data?.metadata?.title === "string" ? data.data.metadata.title.trim() : "";
	const cachePath = await saveText(config, "pages", url, content, "md");
	return {
		url,
		title: title || titleFromText(content, url),
		content,
		error: null,
		mimeType: "text/markdown",
		...(cachePath ? { cachePath } : {}),
	};
}

function capText(text: string, limit: number): string {
	if (text.length <= limit) return text;
	return `${text.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`;
}
