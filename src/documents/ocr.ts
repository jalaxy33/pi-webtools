import type { Config } from "../platform/config.ts";
import { recognizeDocument as recognizeDeepSeek } from "./deepseek-ocr.ts";
import type { DocumentInput, DocumentKind, DocumentResult } from "./types.ts";

export interface OcrProvider {
	name: string;
	supports(kind: DocumentKind): boolean;
	recognize(input: DocumentInput, config: Config, signal?: AbortSignal): Promise<DocumentResult>;
}

const deepseek: OcrProvider = {
	name: "deepseek",
	supports: (kind) => ["pdf", "docx", "doc", "pptx", "ppt", "image"].includes(kind),
	async recognize(input, config, signal) {
		const result = await recognizeDeepSeek(input, config, signal);
		return { text: result.text, provider: "deepseek", pages: result.pages };
	},
};

const PROVIDERS: Record<string, OcrProvider> = { deepseek };

export function getOcrProvider(config: Config): OcrProvider | null {
	return PROVIDERS[config.documents.ocr.provider] ?? null;
}

export async function recognizeWithOcr(input: DocumentInput, config: Config, signal?: AbortSignal): Promise<DocumentResult> {
	const provider = getOcrProvider(config);
	if (!provider) throw new Error(`Unsupported OCR provider: ${config.documents.ocr.provider}`);
	return provider.recognize(input, config, signal);
}
