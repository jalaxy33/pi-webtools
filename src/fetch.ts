import type { AuthProfile, Config } from "./config.ts";
import { assertAuthUrl, authHeaders, resolveAuthProfile } from "./auth.ts";
import { providerConfig } from "./config.ts";
import { pruneCache, writeCacheFile } from "./cache.ts";
import { fetchGitHub, parseGitHubUrl } from "./github.ts";
import { fetchRemote, isHtmlContentType, isPublicHost, isTextContentType } from "./http.ts";
import { detectDocument, documentTitle, extractDocument, type DetectedDocument } from "./documents.ts";
import { recognizeDocument } from "./deepseek-ocr.ts";
import { fetchWithTransport } from "./transport.ts";
import { extractReadable, titleFromText } from "./readable.ts";
import type { FetchItem, FetchMode } from "./types.ts";

const MIN_USEFUL_CHARS = 500;
const CONCURRENCY = 3;

export async function fetchContent(urls: string[], mode: FetchMode, config: Config, signal?: AbortSignal, authRequest?: string | boolean): Promise<FetchItem[]> {
	await pruneCache(config).catch(() => {});
	const auth = resolveAuthProfile(authRequest, config);
	return mapLimit(urls, CONCURRENCY, async (url) => {
		try {
			return await fetchOne(url, mode, config, signal, auth);
		} catch (error) {
			return errorItem(url, messageOf(error));
		}
	});
}

export async function fetchOne(rawUrl: string, mode: FetchMode, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	const url = normalizeUrl(rawUrl);
	if (signal?.aborted) return errorItem(url, "Aborted");
	if (auth) assertAuthUrl(auth, url);

	let github;
	try {
		github = auth ? null : parseGitHubUrl(url);
	} catch {
		github = null;
	}
	if (github && config.github.enabled) {
		const item = await fetchGitHub(github, config, signal);
		return item;
	}

	if (mode === "raw") return fetchRaw(url, config, signal, auth);
	return fetchReadable(url, config, signal, auth);
}

async function fetchRaw(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	try {
		const response = await fetchRemote(url, config, { signal, headers: authHeaders(auth), sameOrigin: Boolean(auth) });
		const detected = detectDocument(response.url || url, response.mimeType, response.bytes);
		if (detected) {
			return errorItem(url, "Binary documents need readable mode; raw mode returns textual HTTP bodies only", response.status);
		}
		if (!isTextContentType(response.mimeType) && !isTextExtension(url)) {
			return errorItem(url, `Unsupported content type in raw mode: ${response.mimeType || "unknown"}`, response.status);
		}
		const prefix = response.status >= 400 ? `HTTP ${response.status}\n\n` : "";
		const content = prefix + response.text;
		const cachePath = !auth || auth.cache === "session" ? await saveText(config, "pages", `${url}#raw`, content, "txt") : undefined;
		return {
			url,
			title: titleFromText(response.text, url),
			content,
			error: null,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
		};
	} catch (error) {
		return errorItem(url, messageOf(error));
	}
}

async function fetchReadable(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	const failures: string[] = [];
	let primary: FetchItem | null = null;

	try {
		primary = await fetchViaHttp(url, config, signal, auth);
	} catch (error) {
		if (signal?.aborted) return errorItem(url, "Aborted");
		failures.push(`http: ${messageOf(error)}`);
	}
	if (auth) return primary ?? errorItem(url, failures.join("; ") || "Could not fetch the URL");

	if (primary) {
		if (primary.error === null && primary.content.length >= MIN_USEFUL_CHARS) return primary;
		if (primary.error && /^HTTP (?:404|410)\b/.test(primary.error)) return primary;
		if (primary.error === null && primary.content.trim().length > 0) {
			const fallback = await tryFallbacks(url, config, signal, failures);
			if (fallback) return fallback;
			return primary;
		}
		if (primary.error) failures.push(`http: ${primary.error}`);
	}

	const fallback = await tryFallbacks(url, config, signal, failures);
	if (fallback) return fallback;
	if (primary) return primary;
	return errorItem(url, failures.length > 0 ? failures.join("; ") : "Could not fetch the URL");
}

async function fetchViaHttp(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	const maxBytes = Math.max(config.fetch.maxBytes, config.documents.enabled ? config.documents.maxMB * 1024 * 1024 : 0);
	const response = await fetchRemote(url, config, {
		signal,
		maxBytes,
		headers: authHeaders(auth),
		sameOrigin: Boolean(auth),
	});
	const saveCache = !auth || auth.cache === "session";
	if (response.status >= 400) return errorItem(url, `HTTP ${response.status}`, response.status);

	const detected = detectDocument(response.url || url, response.mimeType, response.bytes);
	if (detected) {
		if (!config.documents.enabled) return errorItem(url, "Document extraction is disabled by documents.enabled", response.status);
		if (detected.kind === "image") return fetchImage(url, response, detected, config, signal, auth, saveCache);
		return fetchDocument(url, response, detected, config, signal, auth, saveCache);
	}

	if (isHtmlContentType(response.mimeType) || isHtmlExtension(url)) {
		let readable;
		try {
			readable = await extractReadable(response.text, response.url || url);
		} catch (error) {
			return errorItem(url, `Could not extract readable content: ${messageOf(error)}`, response.status);
		}
		if (!readable.content) return errorItem(url, "Could not extract readable content from the page", response.status);
		const cachePath = saveCache ? await saveText(config, "pages", url, readable.content, "md") : undefined;
		return {
			url,
			title: readable.title || titleFromText(readable.content, url),
			content: readable.content,
			error: null,
			mimeType: response.mimeType,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
		};
	}

	if (isTextContentType(response.mimeType) || isTextExtension(url)) {
		const content = response.text;
		const cachePath = saveCache ? await saveText(config, "pages", url, content, "md") : undefined;
		return {
			url,
			title: titleFromText(content, url),
			content,
			error: null,
			mimeType: response.mimeType,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
		};
	}

	return errorItem(url, `Unsupported content type: ${response.mimeType || "unknown"}`, response.status);
}

async function fetchDocument(
	url: string,
	response: Awaited<ReturnType<typeof fetchRemote>>,
	detected: DetectedDocument,
	config: Config,
	signal: AbortSignal | undefined,
	auth: AuthProfile | undefined,
	saveCache: boolean,
): Promise<FetchItem> {
	const sourcePath = saveCache ? await saveBytes(config, "documents", url, response.bytes, detected.extension) : undefined;
	const allowOcr = !auth && config.documents.ocr.mode !== "off";
	let result;
	try {
		result = await extractDocument(detected, response.bytes, config, signal, allowOcr);
	} catch (error) {
		if (signal?.aborted) return errorItem(url, "Aborted", response.status);
		return documentFailure(url, messageOf(error), response.status, sourcePath, config, auth, detected);
	}
	const cachePath = saveCache ? await saveText(config, "documents", url, result.text, "md") : undefined;
	return {
		url,
		title: documentTitle(result.text, url),
		content: result.text,
		error: null,
		mimeType: detected.mimeType,
		status: response.status,
		...(cachePath ? { cachePath } : {}),
		...(sourcePath ? { sourcePath } : {}),
	};
}

async function fetchImage(
	url: string,
	response: Awaited<ReturnType<typeof fetchRemote>>,
	detected: DetectedDocument,
	config: Config,
	signal: AbortSignal | undefined,
	auth: AuthProfile | undefined,
	saveCache: boolean,
): Promise<FetchItem> {
	const ocrEnabled = !auth && config.documents.images === "ocr" && config.documents.ocr.mode !== "off";
	if (!ocrEnabled) {
		const cachePath = saveCache ? await saveBytes(config, "images", url, response.bytes, detected.extension) : undefined;
		if (!cachePath) return errorItem(url, auth ? "Authenticated image fetches need auth cache session" : "Could not save the image to the cache", response.status);
		return {
			url,
			title: titleFromUrl(url),
			content: `Image saved to ${cachePath} (${detected.mimeType}, ${response.bytes.byteLength} bytes). Use the read tool on the path to view it.`,
			error: null,
			mimeType: detected.mimeType,
			status: response.status,
			cachePath,
		};
	}
	const sourcePath = saveCache ? await saveBytes(config, "documents", url, response.bytes, detected.extension) : undefined;
	try {
		const result = await recognizeDocument({ bytes: response.bytes, mimeType: detected.mimeType, filename: detected.filename }, config, signal);
		const cachePath = saveCache ? await saveText(config, "documents", url, result.text, "md") : undefined;
		return {
			url,
			title: documentTitle(result.text, url),
			content: result.text,
			error: null,
			mimeType: detected.mimeType,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
			...(sourcePath ? { sourcePath } : {}),
		};
	} catch (error) {
		if (signal?.aborted) return errorItem(url, "Aborted", response.status);
		const path = sourcePath ? ` Image saved to ${sourcePath}.` : "";
		return errorItem(url, `OCR failed: ${messageOf(error)}.${path}`, response.status);
	}
}

async function tryFallbacks(url: string, config: Config, signal: AbortSignal | undefined, failures: string[]): Promise<FetchItem | null> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const remoteAllowed = await isPublicHost(parsed.hostname, config);
	for (const provider of config.fetch.providers) {
		if (provider === "http") continue;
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
				if (!baseUrl || (!apiKey && !config.providers.firecrawl?.baseUrl)) {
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

async function saveText(config: Config, kind: "pages" | "documents", key: string, text: string, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, text, extension);
	} catch {
		return undefined;
	}
}

async function saveBytes(config: Config, kind: "documents" | "images", key: string, bytes: Uint8Array, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, bytes, extension);
	} catch {
		return undefined;
	}
}

function isTextExtension(url: string): boolean {
	try {
		return /\.(?:txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|toml|log|rst|ini|conf|js|jsx|ts|tsx|py|go|rs|java|c|h|cpp|css)$/i.test(new URL(url).pathname);
	} catch {
		return false;
	}
}

function isHtmlExtension(url: string): boolean {
	try {
		return /\.(?:html?|xhtml)$/i.test(new URL(url).pathname);
	} catch {
		return false;
	}
}

function normalizeUrl(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return trimmed;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
	if (trimmed.startsWith("//")) return `https:${trimmed}`;
	if (/^[^\s/]+\.[^\s/]+/.test(trimmed)) return `https://${trimmed}`;
	return trimmed;
}

function titleFromUrl(url: string): string {
	try {
		const pathname = new URL(url).pathname;
		return decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? url);
	} catch {
		return url;
	}
}

function documentFailure(
	url: string,
	error: string,
	status: number,
	sourcePath: string | undefined,
	config: Config,
	auth: AuthProfile | undefined,
	detected: DetectedDocument,
): FetchItem {
	const saved = sourcePath ? ` Document saved to ${sourcePath}.` : "";
	const suffix = sourcePath
		? " Use documents.command for local extraction, or read the saved file with another tool."
		: auth && config.documents.ocr.mode !== "off"
			? " Authenticated documents are not sent to OCR; use documents.command for local extraction."
			: detected.kind === "xlsx" || detected.kind === "xls" || detected.kind === "epub" || detected.kind === "mobi"
				? " This format needs documents.command; the OCR API does not support it."
				: config.documents.command
					? " The document was not cached; check cache.dir or auth cache settings."
					: config.documents.ocr.mode !== "off"
						? " Configure DEEPSEEK_API_KEY for OCR, or documents.command for local extraction."
						: " Configure documents.command or documents.ocr for this format.";
	return { url, title: "", content: "", error: `${error}.${saved}${suffix}`, status, ...(sourcePath ? { sourcePath } : {}) };
}

function errorItem(url: string, error: string, status?: number): FetchItem {
	return { url, title: "", content: "", error, ...(status !== undefined ? { status } : {}) };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function redact(text: string, secret: string | undefined): string {
	return secret ? text.split(secret).join("[redacted]") : text;
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await run(items[index]!);
		}
	});
	await Promise.all(workers);
	return results;
}
