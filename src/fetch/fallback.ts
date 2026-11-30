import type { Config } from "../platform/config.ts";
import { saveText } from "../platform/cache.ts";
import { fetchRemote, isPublicHost } from "../platform/net.ts";
import { isProviderAvailable, providerConfig } from "../platform/providers.ts";
import { fetchWithTransport } from "../platform/transport.ts";
import { messageOf } from "../shared/error.ts";
import { redact, titleFromText } from "../shared/text.ts";
import type { FetchItem } from "./types.ts";

export async function tryFallbacks(url: string, config: Config, signal: AbortSignal | undefined, failures: string[]): Promise<FetchItem | null> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return null;
	if (config.fetch.fallbacks.length === 0) return null;
	const remoteAllowed = await isPublicHost(parsed.hostname, config);
	for (const provider of config.fetch.fallbacks) {
		if (!remoteAllowed) {
			failures.push(`${provider}: skipped for a non-public host`);
			continue;
		}
		try {
			if (provider === "jina") {
				const item = await fetchViaJina(parsed.href, config, signal);
				if (item) return item;
				failures.push("jina: empty response");
			} else if (provider === "firecrawl") {
				const { apiKey, baseUrl } = providerConfig(config, "firecrawl");
				if (!isProviderAvailable(config, "firecrawl")) {
					failures.push("firecrawl: no API key");
					continue;
				}
				const item = await fetchViaFirecrawl(parsed.href, config, apiKey, baseUrl, signal);
				if (item) return item;
				failures.push("firecrawl: empty response");
			}
		} catch (error) {
			failures.push(`${provider}: ${messageOf(error)}`);
		}
	}
	return null;
}

async function fetchViaJina(url: string, config: Config, signal?: AbortSignal): Promise<FetchItem | null> {
	const response = await fetchRemote(`https://r.jina.ai/${url}`, config, {
		signal,
		headers: { "X-Return-Format": "markdown", "Accept": "text/plain" },
	});
	if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
	const title = response.text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? "";
	const marker = response.text.indexOf("Markdown Content:");
	const content = (marker >= 0 ? response.text.slice(marker + "Markdown Content:".length) : response.text).trim();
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

async function fetchViaFirecrawl(url: string, config: Config, apiKey: string | undefined, baseUrl: string, signal?: AbortSignal): Promise<FetchItem | null> {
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
	const markdown = typeof data.data?.markdown === "string" ? data.data.markdown.trim() : "";
	if (!markdown) return null;
	const title = typeof data.data?.metadata?.title === "string" ? data.data.metadata.title.trim() : "";
	const cachePath = await saveText(config, "pages", url, markdown, "md");
	return {
		url,
		title: title || titleFromText(markdown, url),
		content: markdown,
		error: null,
		mimeType: "text/markdown",
		...(cachePath ? { cachePath } : {}),
	};
}
