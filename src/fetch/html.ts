import { Defuddle } from "defuddle/node";

export type ReadablePage = {
	title: string;
	content: string;
};

export async function extractReadable(html: string, url: string): Promise<ReadablePage> {
	const result = await Defuddle(html, url, {
		markdown: true,
		useAsync: false,
		removeImages: false,
	});
	const content = (result.content ?? "").trim();
	return {
		title: (result.title ?? "").trim(),
		content,
	};
}
