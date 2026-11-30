import type { Config } from "../platform/config.ts";
import { messageOf } from "../shared/error.ts";
import { runDocumentCommand } from "./command.ts";
import { isOcrSupported } from "./detect.ts";
import { extractPdfText } from "./local-pdf.ts";
import { getOcrProvider } from "./ocr.ts";
import type { DetectedDocument, DocumentInput, DocumentResult } from "./types.ts";

export { detectDocument, isOcrSupported } from "./detect.ts";
export { recognizeWithOcr } from "./ocr.ts";
export type { DetectedDocument, DocumentInput, DocumentKind, DocumentResult } from "./types.ts";

type ExtractStep = {
	name: string;
	run: () => Promise<string>;
	required?: boolean;
};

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
	const steps: ExtractStep[] = [];

	if (canOcr && ocr.mode === "always" && provider) {
		steps.push({ name: "ocr", run: async () => (await provider.recognize(input, config, signal)).text });
	}
	if (detected.kind === "pdf" && config.documents.local !== "unpdf" && config.documents.command) {
		steps.push({
			name: "command",
			run: () => runDocumentCommand(input, config, signal),
			required: config.documents.local === "command" && !canOcr,
		});
	}
	if (detected.kind === "pdf" && config.documents.local !== "command") {
		steps.push({
			name: "unpdf",
			run: async () => {
				const pdf = await extractPdfText(bytes, config.documents.maxPages);
				return pdf.text && pdf.truncated ? `${pdf.text}\n\n[Extracted pages 1-${pdf.pages} of ${pdf.totalPages}.]` : pdf.text;
			},
		});
	}
	if (detected.kind !== "pdf" && config.documents.command) {
		steps.push({ name: "command", run: () => runDocumentCommand(input, config, signal) });
	}
	if (canOcr && ocr.mode === "fallback" && provider) {
		steps.push({ name: "ocr", run: async () => (await provider.recognize(input, config, signal)).text });
	}

	for (const step of steps) {
		try {
			const text = await step.run();
			if (text) return { text };
		} catch (error) {
			if (signal?.aborted) throw error;
			errors.push(`${step.name}: ${messageOf(error)}`);
			if (step.required) throw new Error(errors.join("; "));
		}
	}

	const detail = errors.length > 0 ? ` (${errors.join("; ")})` : "";
	if (!isOcrSupported(detected.kind)) {
		throw new Error(`${detected.kind.toUpperCase()} parsing needs documents.command; the OCR API does not support this format${detail}`);
	}
	if (!config.documents.command && (!allowOcr || ocr.mode === "off")) {
		throw new Error(`${detected.kind.toUpperCase()} parsing needs documents.command or documents.ocr${detail}`);
	}
	throw new Error(`No text extracted from ${detected.kind}${detail}`);
}
