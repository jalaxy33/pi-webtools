import type { Config } from "../platform/config.ts";
import { providerConfig } from "../platform/providers.ts";
import { fetchWithTransport } from "../platform/transport.ts";
import { isObject } from "../shared/object.ts";
import { redact } from "../shared/text.ts";
import type { DocumentInput } from "./types.ts";

export type OcrResult = {
	text: string;
	pages: number;
};

/**
 * DeepSeek's OCR endpoint returns per-page text directly. It does not store the
 * file in Files API and does not call a chat model. The purpose field must come
 * before the file field in the multipart body.
 */
export async function recognizeDocument(input: DocumentInput, config: Config, signal?: AbortSignal): Promise<OcrResult> {
	if (config.documents.ocr.backend !== "deepseek") {
		throw new Error(`Unsupported OCR backend: ${config.documents.ocr.backend}`);
	}
	const { apiKey, baseUrl } = providerConfig(config, "deepseek");
	if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not configured for document OCR");
	const { body, contentType } = await multipartBody(config.documents.ocr.purpose, input);
	const timeout = AbortSignal.timeout(config.documents.ocr.timeoutSeconds * 1000);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

	const response = await fetchWithTransport(`${baseUrl}/v1/tools/ocr`, {
		method: "POST",
		headers: {
			"Authorization": `Bearer ${apiKey}`,
			"Content-Type": contentType,
			"Content-Length": String(body.byteLength),
			"Accept": "application/json",
		},
		body,
		signal: combined,
	}, config);

	const raw = await response.text();
	if (!response.ok) {
		throw new Error(`DeepSeek OCR error ${response.status}: ${redact(raw.slice(0, 300), apiKey)}`);
	}
	let data: unknown;
	try {
		data = JSON.parse(raw.trim());
	} catch (error) {
		throw new Error(`DeepSeek OCR returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isObject(data)) throw new Error("DeepSeek OCR returned an unexpected response shape");
	const error = isObject(data.error) ? data.error : null;
	if (error) {
		const message = typeof error.message === "string" ? error.message : "unknown error";
		throw new Error(`DeepSeek OCR failed: ${redact(message, apiKey)}`);
	}
	if (!Array.isArray(data.pages)) throw new Error("DeepSeek OCR returned no pages");

	const totalPages = typeof data.page_count === "number" && Number.isFinite(data.page_count) ? data.page_count : data.pages.length;
	const rendered: string[] = [];
	for (const [position, entry] of data.pages.slice(0, config.documents.maxPages).entries()) {
		if (!isObject(entry)) continue;
		const text = typeof entry.text === "string" ? entry.text.trim() : "";
		if (!text) continue;
		const index = typeof entry.index === "number" && Number.isFinite(entry.index) ? entry.index : position;
		const truncated = entry.finish_reason === "length" ? "\n\n[OCR output for this page reached the length limit.]" : "";
		rendered.push(`<!-- Page ${index + 1} -->\n\n${text}${truncated}`);
	}
	if (rendered.length === 0) throw new Error("DeepSeek OCR returned no text");
	const text = rendered.join("\n\n") + (totalPages > config.documents.maxPages ? `\n\n[OCR extracted pages 1-${config.documents.maxPages} of ${totalPages}.]` : "");
	return { text, pages: totalPages };
}

async function multipartBody(purpose: string, input: DocumentInput): Promise<{ body: Uint8Array; contentType: string }> {
	const form = new FormData();
	form.append("purpose", purpose);
	form.append("file", new Blob([input.bytes], { type: input.mimeType }), sanitizeFilename(input.filename));
	const request = new Request("http://localhost", { method: "POST", body: form });
	const contentType = request.headers.get("content-type");
	if (!contentType) throw new Error("Could not build the OCR multipart request");
	return { body: new Uint8Array(await request.arrayBuffer()), contentType };
}

function sanitizeFilename(value: string): string {
	const name = value.split(/[\\/]/).pop()?.replace(/["\r\n]/g, "").trim();
	return name || "document";
}
