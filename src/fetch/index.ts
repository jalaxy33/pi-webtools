import { pruneCache, saveText } from "../platform/cache.ts";
import type { AuthProfile, Config } from "../platform/config.ts";
import { assertAuthUrl, authHeaders, resolveAuthProfile } from "../platform/auth.ts";
import { fetchRemote, isTextContentType } from "../platform/net.ts";
import { detectDocument } from "../documents/index.ts";
import { titleFromText } from "../shared/text.ts";
import { isTextExtension, normalizeUrl } from "../shared/url.ts";
import { errorItem, messageOf } from "./errors.ts";
import { tryFallbacks } from "./fallback.ts";
import { fetchRepo, parseRepoUrl } from "./repo.ts";
import { fetchViaHttp } from "./http.ts";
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
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return errorItem(url, "Invalid URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return errorItem(url, `Unsupported URL scheme: ${parsed.protocol}`);
	}
	if (parsed.username || parsed.password) {
		return errorItem(url, "URLs with credentials are not supported; use an auth profile");
	}
	if (auth) assertAuthUrl(auth, url);

	let repo;
	try {
		repo = auth || mode === "raw" ? null : parseRepoUrl(url);
	} catch {
		repo = null;
	}
	if (repo && config.repos.enabled) {
		return fetchRepo(repo, config, signal);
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
		const content = (response.status >= 400 ? `HTTP ${response.status}\n\n` : "") + response.text;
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
		const message = messageOf(error);
		if (isTerminalFetchError(message)) return errorItem(url, message);
		failures.push(`http: ${message}`);
	}
	if (auth) return primary ?? errorItem(url, failures.join("; ") || "Could not fetch the URL");

	if (primary) {
		if (primary.error === null && primary.content.length >= MIN_USEFUL_CHARS) return primary;
		if (primary.error && (isTerminalFetchError(primary.error) || /^HTTP (?:404|410)\b/.test(primary.error))) return primary;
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

function isTerminalFetchError(message: string): boolean {
	return /^(?:Response too large\b|Refusing to fetch\b|Unsupported URL scheme\b|URLs with credentials\b|Invalid URL\b)/i.test(message);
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
