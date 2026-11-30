import { extractText } from "unpdf";

export type PdfText = {
	text: string;
	pages: number;
};

export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
	const result = await extractText(bytes, { mergePages: true });
	const text = result.text;
	return {
		text: text.trim(),
		pages: result.totalPages,
	};
}
