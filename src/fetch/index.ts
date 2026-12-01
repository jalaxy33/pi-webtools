import { effectiveContentLimit } from "../platform/config.ts";
import type { AuthProfile, Config } from "../platform/config.ts";
import { isBackendAvailable } from "../platform/backends.ts";
import { pruneCache, saveText } from "../platform/cache.ts";
import { assertAuthUrl, authHeaders, resolveAuthProfile } from "../platform/auth.ts";
import { fetchRemote, isPublicHost, isTextContentType } from "../platform/net.ts";
import { callRemote, isRemoteBackend } from "../backends/index.ts";
import { fetchItem } from "../backends/protocol.ts";
import { detectDocument } from "../documents/index.ts";
import { mapLimit } from "../shared/async.ts";
import { FetchError, isFallbackable, messageOf } from "../shared/error.ts";
import { titleFromText } from "../shared/text.ts";
import { isTextExtension, normalizeUrl } from "../shared/url.ts";
import { errorItem } from "./errors.ts";
import { fetchViaFirecrawl, fetchViaJina } from "./fallback.ts";
import { fetchViaHttp } from "./http.ts";
import { fetchRepo } from "./repo/index.ts";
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
	if (auth) {
		assertAuthUrl(auth, url);
		if (!config.fetch.backends.includes("local")) return errorItem(url, "Authenticated fetches need the local backend in fetch.backends");
	}

	if (!auth && mode !== "raw" && config.repos.enabled) {
		const repo = await fetchRepo(url, config, signal);
		if (repo) return repo;
	}

	if (mode === "raw") return fetchRaw(url, config, signal, auth);
	return fetchReadable(url, config, signal, auth);
}

async function fetchRaw(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	if (!config.fetch.backends.includes("local")) {
		return errorItem(url, "Raw mode needs the local fetch backend in fetch.backends");
	}
	try {
		const response = await fetchRemote(url, config, { signal, headers: authHeaders(auth), sameOrigin: Boolean(auth) });
		const detected = detectDocument(response.url || url, response.mimeType, response.bytes);
		if (detected) {
			return errorItem(url, "Binary documents need readable mode; raw mode returns textual HTTP bodies only", response.status);
		}
		if (!isTextContentType(response.mimeType) && !isTextExtension(url)) {
			return errorItem(url, `Unsupported content type in raw mode: ${response.mimeType || "unknown"}`, response.status);
		}
		const content = capText((response.status >= 400 ? `HTTP ${response.status}\n\n` : "") + response.text, effectiveContentLimit(config, "fetch"));
		const cachePath = !auth || auth.cache === "session" ? await saveText(config, "pages", `${url}#raw`, content, "txt") : undefined;
		return {
			url,
			title: titleFromText(content, url),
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
	let localResult: FetchItem | null = null;
	const maxChars = effectiveContentLimit(config, "fetch");

	for (const name of config.fetch.backends) {
		if (signal?.aborted) return errorItem(url, "Aborted");
		const backend = config.backends[name];
		if (!backend) continue;
		if (auth && backend.adapter !== "local") continue;
		if (backend.adapter !== "local" && !isBackendAvailable(backend)) {
			failures.push(`${name}: not configured`);
			continue;
		}
		try {
			if (backend.adapter === "local") {
				localResult = await fetchViaHttp(url, config, signal, auth);
				if (localResult.error === null && localResult.content.length >= MIN_USEFUL_CHARS) return localResult;
				if (localResult.error && (localResult.status === 404 || localResult.status === 410 || localResult.sourcePath)) return localResult;
				if (localResult.error) failures.push(`local: ${localResult.error}`);
				continue;
			}
			if (!(await isPublicHost(new URL(url).hostname, config))) {
				failures.push(`${name}: skipped for a non-public host`);
				continue;
			}
			if (backend.adapter === "jina") {
				const item = await fetchViaJina(url, config, signal, maxChars);
				if (item) return item;
				failures.push("jina: empty response");
				continue;
			}
			if (backend.adapter === "firecrawl") {
				const item = await fetchViaFirecrawl(url, backend, config, signal, maxChars);
				if (item) return item;
				failures.push("firecrawl: empty response");
				continue;
			}
			if (isRemoteBackend(backend)) {
				const data = await callRemote(backend, "fetch", { url, mode: "readable" }, config, { timeoutSeconds: config.fetch.timeoutSeconds, signal });
				const item = capItem(fetchItem(data, `Backend ${backend.name}`, url), maxChars);
				const cachePath = await saveText(config, "pages", url, item.content, "md");
				return { ...item, ...(cachePath ? { cachePath } : {}) };
			}
			failures.push(`${name}: unsupported fetch adapter`);
		} catch (error) {
			if (signal?.aborted) return errorItem(url, "Aborted");
			if (error instanceof FetchError && !isFallbackable(error)) return errorItem(url, messageOf(error));
			failures.push(`${name}: ${messageOf(error)}`);
		}
	}

	if (localResult) return localResult;
	return errorItem(url, failures.length > 0 ? failures.join("; ") : "Could not fetch the URL");
}

function capItem(item: FetchItem, limit: number): FetchItem {
	if (item.content.length <= limit) return item;
	return {
		...item,
		content: `${item.content.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`,
	};
}

function capText(text: string, limit: number): string {
	if (text.length <= limit) return text;
	return `${text.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`;
}
