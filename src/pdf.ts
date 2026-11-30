import { extractText } from "unpdf";

export type PdfText = {
	text: string;
	pages: number;
	totalPages: number;
	truncated: boolean;
};

export async function extractPdfText(bytes: Uint8Array, maxPages: number): Promise<PdfText> {
	// pdf.js transfers the input buffer; keep the caller's bytes usable for a later OCR fallback.
	const result = await extractText(new Uint8Array(bytes), { mergePages: false });
	const pages = Array.isArray(result.text) ? result.text : [result.text];
	const selected = pages.slice(0, maxPages);
	const rendered = selected.flatMap((page, index) => {
		const text = page.trim();
		return text ? [`<!-- Page ${index + 1} -->\n\n${text}`] : [];
	});
	return {
		text: rendered.join("\n\n"),
		pages: selected.length,
		totalPages: result.totalPages,
		truncated: pages.length > maxPages,
	};
}

export function pdfTitle(text: string, url: string): string {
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
