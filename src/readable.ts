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

export function titleFromText(text: string, url: string): string {
	const heading = text.match(/^#{1,2}\s+(.+)$/m)?.[1]?.replace(/\*+/g, "").trim();
	if (heading) return heading;
	try {
		const pathname = new URL(url).pathname;
		const name = pathname.split("/").filter(Boolean).pop();
		if (name) return decodeURIComponent(name);
	} catch {
		// Fall through to the raw URL.
	}
	return url;
}
