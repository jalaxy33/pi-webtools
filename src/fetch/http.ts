import type { AuthProfile, Config } from "../platform/config.ts";
import { authHeaders } from "../platform/auth.ts";
import { saveBytes, saveText } from "../platform/cache.ts";
import { fetchRemote, isHtmlContentType, isTextContentType } from "../platform/net.ts";
import { detectDocument, extractDocument, recognizeWithOcr, type DetectedDocument } from "../documents/index.ts";
import { documentTitle, titleFromText } from "../shared/text.ts";
import { isHtmlExtension, isTextExtension, titleFromUrl } from "../shared/url.ts";
import { errorItem, messageOf } from "./errors.ts";
import { extractReadable } from "./html.ts";
import type { FetchItem } from "./types.ts";

export async function fetchViaHttp(url: string, config: Config, signal?: AbortSignal, auth?: AuthProfile): Promise<FetchItem> {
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
		const result = await recognizeWithOcr({ bytes: response.bytes, mimeType: detected.mimeType, filename: detected.filename }, config, signal);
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
