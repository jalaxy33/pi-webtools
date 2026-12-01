import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../platform/config.ts";
import { effectiveContentLimit } from "../platform/config.ts";
import { ensureDir } from "../platform/cache.ts";
import { callRemote, isRemoteBackend } from "../backends/index.ts";
import { documentsText } from "../backends/protocol.ts";
import { messageOf } from "../shared/error.ts";
import { recognizeDocument } from "./deepseek-ocr.ts";
import { extractPdfText } from "./local-pdf.ts";
import type { DetectedDocument, DocumentInput, DocumentKind, DocumentResult } from "./types.ts";

export { detectDocument } from "./detect.ts";
export type { DetectedDocument, DocumentInput, DocumentKind, DocumentResult } from "./types.ts";

type ExtractOptions = {
	signal?: AbortSignal;
	sourcePath?: string;
	allowRemote?: boolean;
};

export function hasDocumentExtractor(kind: DocumentKind, config: Config, allowRemote = true): boolean {
	return config.documents.extractors.some((extractor) => {
		const backend = config.backends[extractor.backend];
		if (!backend?.documents) return false;
		if (!allowRemote && (isRemoteBackend(backend) || backend.adapter === "deepseek")) return false;
		const formats = extractor.formats ?? backend.documents.formats;
		return formats.includes(kind);
	});
}

export async function extractDocument(
	detected: DetectedDocument,
	bytes: Uint8Array,
	config: Config,
	options: ExtractOptions = {},
): Promise<DocumentResult> {
	const input: DocumentInput = { bytes, mimeType: detected.mimeType, filename: detected.filename };
	const errors: string[] = [];
	const limit = effectiveContentLimit(config, "documents");

	for (const extractor of config.documents.extractors) {
		const backend = config.backends[extractor.backend];
		if (!backend?.documents) continue;
		if (options.allowRemote === false && (isRemoteBackend(backend) || backend.adapter === "deepseek")) continue;
		const formats = extractor.formats ?? backend.documents.formats;
		if (!formats.includes(detected.kind)) continue;
		const paged = backend.documents.paged;
		const maxPages = paged ? (extractor.maxPages ?? config.documents.maxPages) : undefined;
		const timeoutSeconds = extractor.timeoutSeconds ?? config.documents.timeoutSeconds;
		const output = extractor.output ?? "text";
		try {
			let text: string;
			let truncated = false;
			if (isRemoteBackend(backend)) {
				let tempDir: string | undefined;
				let inputPath = options.sourcePath;
				if (backend.adapter === "command" && !inputPath) {
					const root = join(config.cache.dir, "commands");
					await ensureDir(root);
					tempDir = await mkdtemp(join(root, "doc-"));
					inputPath = join(tempDir, `input.${detected.extension}`);
					await writeFile(inputPath, bytes, { mode: 0o600 });
				}
				let data: unknown;
				try {
					data = await callRemote(backend, "documents", {
						filename: detected.filename,
						mimeType: detected.mimeType,
						output,
						...(maxPages !== undefined ? { maxPages } : {}),
						...(inputPath ? { path: inputPath } : {}),
					}, config, {
						timeoutSeconds,
						signal: options.signal,
						file: { bytes, filename: detected.filename, mimeType: detected.mimeType },
					});
				} finally {
					if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
				}
				const parsed = documentsText(data, `Backend ${backend.name}`);
				if (parsed.pages) {
					const pages = maxPages !== undefined ? parsed.pages.slice(0, maxPages) : parsed.pages;
					truncated = pages.length < parsed.pages.length;
					text = pages.map((page, index) => `<!-- Page ${index + 1} -->\n\n${page}`).join("\n\n");
					if (truncated) text += `\n\n[Extracted pages 1-${pages.length} of ${parsed.pages.length}.]`;
				} else {
					text = parsed.text;
				}
			} else if (backend.adapter === "unpdf") {
				if (detected.kind !== "pdf") throw new Error("unpdf only supports PDF");
				const pdf = await extractPdfText(bytes, maxPages ?? config.documents.maxPages);
				text = pdf.text;
				truncated = pdf.truncated;
			} else if (backend.adapter === "deepseek") {
				const result = await recognizeDocument(input, backend, config, output, maxPages ?? config.documents.maxPages, timeoutSeconds, options.signal);
				text = result.text;
				truncated = result.truncated;
			} else {
				throw new Error(`Backend "${backend.name}" has no documents implementation`);
			}
			if (!text.trim()) {
				errors.push(`${extractor.backend}: no text`);
				continue;
			}
			const capped = capText(text, limit);
			return { text: capped.text, truncated: truncated || capped.truncated };
		} catch (error) {
			if (options.signal?.aborted) throw error;
			errors.push(`${extractor.backend}: ${messageOf(error)}`);
		}
	}

	const detail = errors.length > 0 ? ` (${errors.join("; ")})` : "";
	if (!hasDocumentExtractor(detected.kind, config, options.allowRemote !== false)) {
		throw new Error(`No extractor supports ${detected.kind}${detail}`);
	}
	throw new Error(`No text extracted from ${detected.kind}${detail}`);
}

function capText(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: `${text.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`, truncated: true };
}
