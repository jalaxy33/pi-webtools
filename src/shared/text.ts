export function titleFromText(text: string, url: string): string {
	const heading = text.match(/^#{1,2}\s+(.+)$/m)?.[1]?.replace(/\*+/g, "").trim();
	if (heading) return heading;
	return titleFromUrl(url);
}

export function documentTitle(text: string, url: string): string {
	const line = text
		.split("\n")
		.map((entry) => entry.trim())
		.find((entry) => entry && !entry.startsWith("<!--"));
	if (line) return line.replace(/^#+\s*/, "").replace(/\*+/g, "").trim().slice(0, 120);
	return titleFromUrl(url);
}

export function redact(text: string, secret: string | undefined): string {
	return secret ? text.split(secret).join("[redacted]") : text;
}

function titleFromUrl(url: string): string {
	try {
		const pathname = new URL(url).pathname;
		return decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? url);
	} catch {
		return url;
	}
}
