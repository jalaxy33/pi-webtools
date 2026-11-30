export function normalizeUrl(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return trimmed;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
	const scheme = /^([a-z][a-z0-9+.-]*):(?!\/\/)/i.exec(trimmed);
	if (scheme && !scheme[1]!.includes(".") && !/^\d+(?:[/?#]|$)/.test(trimmed.slice(scheme[0].length))) return trimmed;
	if (trimmed.startsWith("//")) return `https:${trimmed}`;
	if (/^[^\s/]+\.[^\s/]+/.test(trimmed)) return `https://${trimmed}`;
	return trimmed;
}

export function titleFromUrl(url: string): string {
	try {
		const pathname = new URL(url).pathname;
		return decodeURIComponent(pathname.split("/").filter(Boolean).pop() ?? url);
	} catch {
		return url;
	}
}

export function isTextExtension(url: string): boolean {
	try {
		return /\.(?:txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|toml|log|rst|ini|conf|js|jsx|ts|tsx|py|go|rs|java|c|h|cpp|css)$/i.test(new URL(url).pathname);
	} catch {
		return false;
	}
}

export function isHtmlExtension(url: string): boolean {
	try {
		return /\.(?:html?|xhtml)$/i.test(new URL(url).pathname);
	} catch {
		return false;
	}
}
