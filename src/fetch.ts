import type { AuthProfile, Config } from "./config.ts";
import { assertAuthUrl, authHeaders, resolveAuthProfile } from "./auth.ts";
import { providerConfig } from "./config.ts";
import { pruneCache, writeCacheFile } from "./cache.ts";
import { fetchGitHub, parseGitHubUrl } from "./github.ts";
import { fetchRemote, isHtmlContentType, isImageContentType, isPdfBytes, isPdfResponse, isPublicHost, isTextContentType, imageExtension } from "./http.ts";
import { extractPdfText, pdfTitle } from "./pdf.ts";
import { recognizePdf } from "./deepseek-ocr.ts";
import { runPdfCommand } from "./pdf-command.ts";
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
		if (isPdfResponse(response.url, response.contentType, response.mimeType) || isPdfBytes(response.bytes)) {
			return errorItem(url, "PDFs are binary; use readable mode to extract their text", response.status);
		}
		if (!isTextContentType(response.mimeType)) {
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
	const maxBytes = Math.max(config.fetch.maxBytes, config.pdf.enabled ? config.pdf.maxMB * 1024 * 1024 : 0);
	const response = await fetchRemote(url, config, {
		signal,
		maxBytes,
		headers: authHeaders(auth),
		sameOrigin: Boolean(auth),
	});
	const saveCache = !auth || auth.cache === "session";
	if (response.status >= 400) {
		return errorItem(url, `HTTP ${response.status}`, response.status);
	}

	if (isPdfResponse(response.url, response.contentType, response.mimeType) || isPdfBytes(response.bytes)) {
		if (!config.pdf.enabled) return errorItem(url, "PDF extraction is disabled by pdf.enabled", response.status);
		const sourcePath = saveCache ? await saveBytes(config, "pdf", url, response.bytes, "pdf") : undefined;
		const errors: string[] = [];
		let text = "";
		// Authenticated content never goes to a hosted extractor, including OCR.
		const allowOcr = !auth && config.pdf.ocr !== "off";

		if (allowOcr && config.pdf.ocr === "always") {
			try {
				text = (await recognizePdf(response.bytes, config, signal)).text;
			} catch (error) {
				if (signal?.aborted) return errorItem(url, "Aborted", response.status);
				errors.push(`ocr: ${messageOf(error)}`);
			}
		}

		if (!text && config.pdf.provider !== "unpdf" && config.pdf.command) {
			try {
				text = await runPdfCommand(response.bytes, config, config.pdf.maxPages, signal);
			} catch (error) {
				if (signal?.aborted) return errorItem(url, "Aborted", response.status);
				errors.push(`command: ${messageOf(error)}`);
				if (config.pdf.provider === "command" && config.pdf.ocr === "off") {
					return pdfFailure(url, errors.join("; "), response.status, sourcePath, config, auth);
				}
			}
		}

		if (!text && config.pdf.provider !== "command") {
			try {
				const pdf = await extractPdfText(response.bytes, config.pdf.maxPages);
				text = pdf.text;
				if (text && pdf.truncated) text += `\n\n[Extracted pages 1-${pdf.pages} of ${pdf.totalPages}.]`;
			} catch (error) {
				errors.push(`unpdf: ${messageOf(error)}`);
			}
		}

		if (!text && allowOcr && config.pdf.ocr === "fallback") {
			try {
				text = (await recognizePdf(response.bytes, config, signal)).text;
			} catch (error) {
				if (signal?.aborted) return errorItem(url, "Aborted", response.status);
				errors.push(`ocr: ${messageOf(error)}`);
			}
		}

		if (!text && auth && config.pdf.ocr !== "off") {
			errors.push("ocr: skipped for an authenticated fetch");
		}
		if (!text) {
			const detail = errors.length > 0 ? ` (${errors.join("; ")})` : "";
			return pdfFailure(url, `PDF has no extractable text layer${detail}`, response.status, sourcePath, config, auth);
		}

		const cachePath = saveCache ? await saveText(config, "pdf", url, text, "md") : undefined;
		return {
			url,
			title: pdfTitle(text, url),
			content: text,
			error: null,
			mimeType: response.mimeType,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
			...(sourcePath ? { sourcePath } : {}),
		};
	}

	if (isImageContentType(response.mimeType)) {
		const cachePath = saveCache ? await saveBytes(config, "images", url, response.bytes, imageExtension(response.mimeType)) : undefined;
		if (!cachePath) return errorItem(url, auth ? "Authenticated image fetches need auth cache session" : "Could not save the image to the cache", response.status);
		return {
			url,
			title: titleFromUrl(url),
			content: `Image saved to ${cachePath} (${response.mimeType}, ${response.bytes.byteLength} bytes). Use the read tool on the path to view it.`,
			error: null,
			mimeType: response.mimeType,
			status: response.status,
			cachePath,
		};
	}

	if (isHtmlContentType(response.mimeType)) {
		let readable;
		try {
			readable = await extractReadable(response.text, response.url || url);
		} catch (error) {
			return errorItem(url, `Could not extract readable content: ${messageOf(error)}`, response.status);
		}
		if (!readable.content) {
			return errorItem(url, "Could not extract readable content from the page", response.status);
		}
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

	if (isTextContentType(response.mimeType)) {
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

async function saveText(config: Config, kind: "pages" | "pdf", key: string, text: string, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, text, extension);
	} catch {
		return undefined;
	}
}

async function saveBytes(config: Config, kind: "pdf" | "images", key: string, bytes: Uint8Array, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, bytes, extension);
	} catch {
		return undefined;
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

function pdfFailure(url: string, error: string, status: number, sourcePath: string | undefined, config: Config, auth?: AuthProfile): FetchItem {
	const suffix = sourcePath
		? ` PDF saved to ${sourcePath}. Use bash with a local OCR/parser (for example ocrmypdf, marker, or pdftotext), or read the PDF pages as images.`
		: auth && config.pdf.ocr !== "off"
			? " Authenticated PDFs are not sent to OCR; use pdf.command for local extraction."
			: config.pdf.command
				? " The PDF was not cached; check cache.dir or auth cache settings."
				: config.pdf.ocr !== "off"
					? " Configure DEEPSEEK_API_KEY for OCR, or pdf.command for local extraction."
					: " Configure pdf.command with a local OCR/parser for scanned documents.";
	return { url, title: "", content: "", error: `${error}.${suffix}`, status, ...(sourcePath ? { sourcePath } : {}) };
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
