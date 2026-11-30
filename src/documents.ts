import { extname } from "node:path";
import type { Config } from "./config.ts";
import { runDocumentCommand } from "./document-command.ts";
import { recognizeDocument, type OcrInput } from "./deepseek-ocr.ts";
import { extractPdfText } from "./pdf.ts";

export type DocumentKind =
	| "pdf"
	| "docx"
	| "doc"
	| "pptx"
	| "ppt"
	| "xlsx"
	| "xls"
	| "epub"
	| "mobi"
	| "image";

export type DetectedDocument = {
	kind: DocumentKind;
	mimeType: string;
	extension: string;
	filename: string;
};

export type DocumentResult = {
	text: string;
	provider: string;
	pages?: number;
};

const MIME_BY_KIND: Record<DocumentKind, string> = {
	pdf: "application/pdf",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	doc: "application/msword",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	ppt: "application/vnd.ms-powerpoint",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	xls: "application/vnd.ms-excel",
	epub: "application/epub+zip",
	mobi: "application/x-mobipocket-ebook",
	image: "application/octet-stream",
};

const EXTENSION_BY_KIND: Record<DocumentKind, string> = {
	pdf: "pdf",
	docx: "docx",
	doc: "doc",
	pptx: "pptx",
	ppt: "ppt",
	xlsx: "xlsx",
	xls: "xls",
	epub: "epub",
	mobi: "mobi",
	image: "bin",
};

const KIND_BY_MIME: Record<string, DocumentKind> = {
	"application/pdf": "pdf",
	"application/msword": "doc",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
	"application/vnd.ms-powerpoint": "ppt",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
	"application/vnd.ms-excel": "xls",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
	"application/epub+zip": "epub",
	"application/x-mobipocket-ebook": "mobi",
	"application/x-mobipocket": "mobi",
	"image/png": "image",
	"image/jpeg": "image",
	"image/gif": "image",
	"image/webp": "image",
	"image/bmp": "image",
	"image/tiff": "image",
};

const KIND_BY_EXTENSION: Record<string, DocumentKind> = {
	".pdf": "pdf",
	".docx": "docx",
	".doc": "doc",
	".pptx": "pptx",
	".ppt": "ppt",
	".xlsx": "xlsx",
	".xls": "xls",
	".epub": "epub",
	".mobi": "mobi",
	".png": "image",
	".jpg": "image",
	".jpeg": "image",
	".gif": "image",
	".webp": "image",
	".bmp": "image",
	".tif": "image",
	".tiff": "image",
};

const OCR_KINDS: DocumentKind[] = ["pdf", "docx", "doc", "pptx", "ppt", "image"];

export function detectDocument(url: string, mimeType: string, bytes: Uint8Array): DetectedDocument | null {
	const filename = filenameFromUrl(url);
	const extension = extname(filename).toLowerCase();
	const serverKind = KIND_BY_MIME[mimeType] ?? KIND_BY_EXTENSION[extension];
	const kind = kindFromBytes(bytes, serverKind);
	if (!kind) return null;
	const image = kind === "image" ? imageFormat(bytes) : null;
	const resolvedMime = image?.mimeType ?? (KIND_BY_MIME[mimeType] === kind ? mimeType : MIME_BY_KIND[kind]);
	const resolvedExtension = image?.extension ?? (extension && KIND_BY_EXTENSION[extension] === kind
		? extension.slice(1)
		: EXTENSION_BY_KIND[kind]);
	return {
		kind,
		mimeType: resolvedMime,
		extension: resolvedExtension,
		filename: filename || `document.${resolvedExtension}`,
	};
}

export function isOcrSupported(kind: DocumentKind): boolean {
	return OCR_KINDS.includes(kind);
}

export async function extractDocument(
	detected: DetectedDocument,
	bytes: Uint8Array,
	config: Config,
	signal?: AbortSignal,
	allowOcr = true,
): Promise<DocumentResult> {
	const errors: string[] = [];
	const ocr = config.documents.ocr;
	const canOcr = allowOcr && ocr.mode !== "off" && isOcrSupported(detected.kind);
	const input: OcrInput = { bytes, mimeType: detected.mimeType, filename: detected.filename };
	let text = "";

	if (canOcr && ocr.mode === "always") {
		try {
			const result = await recognizeDocument(input, config, signal);
			return { text: result.text, provider: ocr.provider, pages: result.pages };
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

	if (!text && canOcr && ocr.mode === "fallback") {
		try {
			const result = await recognizeDocument(input, config, signal);
			return { text: result.text, provider: ocr.provider, pages: result.pages };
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

export function documentTitle(text: string, url: string): string {
	const line = text
		.split("\n")
		.map((entry) => entry.trim())
		.find((entry) => entry && !entry.startsWith("<!--"));
	if (line) return line.replace(/^#+\s*/, "").replace(/\*+/g, "").trim().slice(0, 120);
	try {
		return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? url);
	} catch {
		return url;
	}
}

function kindFromBytes(bytes: Uint8Array, serverKind: DocumentKind | undefined): DocumentKind | null {
	if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
	if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
		return serverKind === "docx" || serverKind === "pptx" || serverKind === "xlsx" || serverKind === "epub" ? serverKind : null;
	}
	if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
		return serverKind === "doc" || serverKind === "ppt" || serverKind === "xls" ? serverKind : null;
	}
	if (bytes.length > 64 && Buffer.from(bytes.subarray(60, 68)).toString("latin1") === "BOOKMOBI") return "mobi";
	return imageKind(bytes);
}

function imageFormat(bytes: Uint8Array): { mimeType: string; extension: string } | null {
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return { mimeType: "image/png", extension: "png" };
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { mimeType: "image/jpeg", extension: "jpg" };
	if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return { mimeType: "image/gif", extension: "gif" };
	if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length > 12 && Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") return { mimeType: "image/webp", extension: "webp" };
	if (startsWith(bytes, [0x42, 0x4d])) return { mimeType: "image/bmp", extension: "bmp" };
	if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return { mimeType: "image/tiff", extension: "tiff" };
	return null;
}

function imageKind(bytes: Uint8Array): DocumentKind | null {
	return imageFormat(bytes) ? "image" : null;
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
	if (bytes.length < prefix.length) return false;
	return prefix.every((value, index) => bytes[index] === value);
}

function filenameFromUrl(url: string): string {
	try {
		const name = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
		return name.replace(/[\\/\r\n"]/g, "").trim();
	} catch {
		return "";
	}
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
