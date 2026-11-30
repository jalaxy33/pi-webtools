import type { Config } from "../platform/config.ts";
import { runDocumentCommand } from "./command.ts";
import { isOcrSupported } from "./detect.ts";
import { extractPdfText } from "./local-pdf.ts";
import { getOcrProvider } from "./ocr.ts";
import type { DetectedDocument, DocumentInput, DocumentResult } from "./types.ts";

export { detectDocument, isOcrSupported } from "./detect.ts";
export { recognizeWithOcr } from "./ocr.ts";
export type { DetectedDocument, DocumentInput, DocumentKind, DocumentResult } from "./types.ts";

export async function extractDocument(
	detected: DetectedDocument,
	bytes: Uint8Array,
	config: Config,
	signal?: AbortSignal,
	allowOcr = true,
): Promise<DocumentResult> {
	const errors: string[] = [];
	const ocr = config.documents.ocr;
	const provider = getOcrProvider(config);
	const canOcr = allowOcr && ocr.mode !== "off" && isOcrSupported(detected.kind) && provider !== null;
	const input: DocumentInput = { bytes, mimeType: detected.mimeType, filename: detected.filename };
	let text = "";

	if (canOcr && ocr.mode === "always" && provider) {
		try {
			const result = await provider.recognize(input, config, signal);
			return { text: result.text, provider: result.provider, pages: result.pages };
		} catch (error) {
			if (signal?.aborted) throw error;
			errors.push(`ocr: ${messageOf(error)}`);
		}
	}

	if (detected.kind === "pdf" && config.documents.provider !== "unpdf" && config.documents.command) {
		try {
			text = await runDocumentCommand(input, config, signal);
		} catch (error) {
			if (signal?.aborted) throw error;
			errors.push(`command: ${messageOf(error)}`);
			if (config.documents.provider === "command" && !canOcr) {
				throw new Error(errors.join("; "));
			}
		}
	}

	if (!text && detected.kind === "pdf" && config.documents.provider !== "command") {
		try {
			const pdf = await extractPdfText(bytes, config.documents.maxPages);
			text = pdf.text;
			if (text && pdf.truncated) text += `\n\n[Extracted pages 1-${pdf.pages} of ${pdf.totalPages}.]`;
		} catch (error) {
			errors.push(`unpdf: ${messageOf(error)}`);
		}
	}

	if (!text && detected.kind !== "pdf" && config.documents.command) {
		try {
			text = await runDocumentCommand(input, config, signal);
		} catch (error) {
			if (signal?.aborted) throw error;
			errors.push(`command: ${messageOf(error)}`);
		}
	}

	if (!text && canOcr && ocr.mode === "fallback" && provider) {
		try {
			const result = await provider.recognize(input, config, signal);
			return { text: result.text, provider: result.provider, pages: result.pages };
		} catch (error) {
			if (signal?.aborted) throw error;
			errors.push(`ocr: ${messageOf(error)}`);
		}
	}

	if (text) return { text, provider: "local" };
	const detail = errors.length > 0 ? ` (${errors.join("; ")})` : "";
	if (!isOcrSupported(detected.kind)) {
		throw new Error(`${detected.kind.toUpperCase()} parsing needs documents.command; the OCR API does not support this format${detail}`);
	}
	if (!config.documents.command && (!allowOcr || ocr.mode === "off")) {
		throw new Error(`${detected.kind.toUpperCase()} parsing needs documents.command or documents.ocr${detail}`);
	}
	throw new Error(`No text extracted from ${detected.kind}${detail}`);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
