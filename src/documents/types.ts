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

export type DocumentInput = {
	bytes: Uint8Array;
	mimeType: string;
	filename: string;
};

export type DocumentResult = {
	text: string;
	provider: string;
	pages?: number;
};
