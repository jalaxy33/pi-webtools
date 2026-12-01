import type { AuthProfile, Config } from "../platform/config.ts";
import { effectiveContentLimit } from "../platform/config.ts";
import { authHeaders } from "../platform/auth.ts";
import { saveBytes, saveText } from "../platform/cache.ts";
import { fetchRemote, isHtmlContentType, isTextContentType } from "../platform/net.ts";
import { detectDocument, extractDocument, hasDocumentExtractor, type DetectedDocument } from "../documents/index.ts";
import { documentTitle, titleFromText } from "../shared/text.ts";
import { isHtmlExtension, isTextExtension, titleFromUrl } from "../shared/url.ts";
import { errorItem, messageOf } from "./errors.ts";
import { extractReadable } from "./html.ts";
import type { FetchItem } from "./types.ts";

export async function fetchViaHttp(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
	const maxBytes = config.documents.enabled ? config.documents.maxMB * 1024 * 1024 : config.fetch.maxBytes;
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
		const content = capText(readable.content, effectiveContentLimit(config, "fetch"));
		const cachePath = saveCache ? await saveText(config, "pages", url, content, "md") : undefined;
		return {
			url,
			title: readable.title || titleFromText(content, url),
			content,
			error: null,
			mimeType: response.mimeType,
			status: response.status,
			...(cachePath ? { cachePath } : {}),
		};
	}

	if (isTextContentType(response.mimeType) || isTextExtension(url)) {
		const content = capText(response.text, effectiveContentLimit(config, "fetch"));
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
	const sourcePath = saveCache ? await saveBytes(config, "downloads", url, response.bytes, detected.extension) : undefined;
	const allowRemote = !auth;
	if (detected.kind === "image" && !hasDocumentExtractor("image", config, allowRemote)) {
		if (config.documents.unhandled === "error") {
			return documentFailure(url, `No extractor supports image`, response.status, sourcePath, detected);
		}
		const imagePath = saveCache ? await saveBytes(config, "images", url, response.bytes, detected.extension) : undefined;
		if (!imagePath) {
			return documentFailure(url, auth ? "Authenticated image fetches need auth cache session" : "Could not save the image", response.status, sourcePath, detected);
		}
		return {
			url,
			title: titleFromUrl(url),
			content: `Image saved to ${imagePath} (${detected.mimeType}, ${response.bytes.byteLength} bytes). Use the read tool on the path to view it.`,
			error: null,
			mimeType: detected.mimeType,
			status: response.status,
			cachePath: imagePath,
			...(sourcePath ? { sourcePath } : {}),
		};
	}

	try {
		const result = await extractDocument(detected, response.bytes, config, { signal, allowRemote, ...(sourcePath ? { sourcePath } : {}) });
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
		if (!hasDocumentExtractor(detected.kind, config, allowRemote) && config.documents.unhandled === "save" && sourcePath) {
			return {
				url,
				title: documentTitle("", url),
				content: `Document saved to ${sourcePath}. No extractor matched this format.`,
				error: null,
				mimeType: detected.mimeType,
				status: response.status,
				sourcePath,
			};
		}
		return documentFailure(url, messageOf(error), response.status, sourcePath, detected);
	}
}

function documentFailure(
	url: string,
	error: string,
	status: number,
	sourcePath: string | undefined,
	detected: DetectedDocument,
): FetchItem {
	const saved = sourcePath ? ` Document saved to ${sourcePath}.` : "";
	const suffix = sourcePath
		? " Add a matching documents.extractors entry to parse it."
		: " Configure documents.extractors for this format.";
	return { url, title: "", content: "", error: `${error}.${saved}${suffix}`, status, ...(sourcePath ? { sourcePath } : {}) };
}

function capText(text: string, limit: number): string {
	if (text.length <= limit) return text;
	return `${text.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`;
}
