import { randomUUID } from "node:crypto";
import type { Config } from "../platform/config.ts";
import { providerConfig } from "../platform/providers.ts";
import { fetchWithTransport } from "../platform/transport.ts";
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
	if (config.documents.ocr.provider !== "deepseek") {
		throw new Error(`Unsupported OCR provider: ${config.documents.ocr.provider}`);
	}
	const { apiKey, baseUrl } = providerConfig(config, "deepseek");
	if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not configured for document OCR");
	const boundary = `----pi-webtools-${randomUUID()}`;
	const body = multipartBody(boundary, config.documents.ocr.purpose, input);
	const timeout = AbortSignal.timeout(config.documents.ocr.timeoutSeconds * 1000);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

	const response = await fetchWithTransport(`${baseUrl}/v1/tools/ocr`, {
		method: "POST",
		headers: {
			"Authorization": `Bearer ${apiKey}`,
			"Content-Type": `multipart/form-data; boundary=${boundary}`,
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

function multipartBody(boundary: string, purpose: string, input: DocumentInput): Buffer {
	const filename = sanitizeFilename(input.filename);
	const head = Buffer.from(
		`--${boundary}\r\n` +
		`Content-Disposition: form-data; name="purpose"\r\n\r\n` +
		`${purpose}\r\n` +
		`--${boundary}\r\n` +
		`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
		`Content-Type: ${input.mimeType}\r\n\r\n`,
		"utf8",
	);
	const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
	return Buffer.concat([head, Buffer.from(input.bytes), tail]);
}

function sanitizeFilename(value: string): string {
	const name = value.split(/[\\/]/).pop()?.replace(/["\r\n]/g, "").trim();
	return name || "document";
}

function redact(text: string, secret: string): string {
	return secret ? text.split(secret).join("[redacted]") : text;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
