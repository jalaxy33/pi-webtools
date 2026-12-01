import type { RepoLayout } from "../../platform/backends.ts";
import type { RepoBase, RepoKind, RepoTarget } from "./types.ts";

const NAME = /^[A-Za-z0-9._~+@-]+$/;
const GITEA_HOSTS = new Set(["codeberg.org", "gitea.com"]);

export function parseRepoUrl(raw: string, layout: RepoLayout = "auto"): RepoTarget | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password) return null;
	url.search = "";
	url.hash = "";
	const host = canonicalHost(url.host);
	const hostname = canonicalHost(url.hostname);
	const known = hostname.replace(/^www\./, "");
	const cloneHost = host.replace(/^www\./, "");
	const segments = pathSegments(url);
	if (segments.length === 0) return null;

	if (layout === "auto") {
		if (known === "raw.githubusercontent.com") return parseGitHubRaw(url, segments);
		if (known === "github.com") return parseGitHub(url, cloneHost, segments);
		if (known === "gitlab.com") return parseGitLab(url, cloneHost, segments);
		if (known === "bitbucket.org") return parseBitbucket(url, cloneHost, segments);
		if (GITEA_HOSTS.has(known)) return parseGitea(url, cloneHost, segments);
		return parseExplicitGit(url, host, segments);
	}
	switch (layout) {
		case "github": return known === "raw.githubusercontent.com" ? parseGitHubRaw(url, segments) : parseGitHub(url, cloneHost, segments);
		case "gitlab": return parseGitLab(url, cloneHost, segments);
		case "bitbucket": return parseBitbucket(url, cloneHost, segments);
		case "gitea": return parseGitea(url, cloneHost, segments);
		case "generic": return parseExplicitGit(url, host, segments);
	}
}

function parseGitHub(url: URL, host: string, segments: string[]): RepoTarget | null {
	if (segments.length < 2) return null;
	const owner = segments[0]!;
	const repo = stripGit(segments[1]!);
	if (!validName(owner) || !validName(repo)) return null;
	if (segments.length === 2) return makeTarget(url, host, "repo", owner, repo);

	const action = segments[2];
	if (action !== "tree" && action !== "blob" && action !== "raw") return null;
	if (segments.length < 4) return null;
	const ref = segments[3]!;
	const path = pathFrom(segments.slice(4));
	if (path === null) return null;
	if (action === "tree" && !path) return makeTarget(url, host, "repo", owner, repo, ref);
	if (!path) return null;
	return makeTarget(url, host, action === "tree" ? "tree" : "blob", owner, repo, ref, path);
}

function parseGitHubRaw(url: URL, segments: string[]): RepoTarget | null {
	if (segments.length < 4) return null;
	const owner = segments[0]!;
	const repo = stripGit(segments[1]!);
	const ref = segments[2]!;
	const path = pathFrom(segments.slice(3));
	if (!path) return null;
	return makeTarget(url, "github.com", "blob", owner, repo, ref, path);
}

function parseGitLab(url: URL, host: string, segments: string[]): RepoTarget | null {
	const marker = segments.indexOf("-");
	const project = marker === -1 ? segments : segments.slice(0, marker);
	if (project.length < 2) return null;
	const repo = stripGit(project.at(-1)!);
	const owner = project.slice(0, -1).join("/");
	if (!validName(repo) || !owner) return null;
	if (marker === -1) return makeTarget(url, host, "repo", owner, repo);

	const action = segments[marker + 1];
	if (action !== "tree" && action !== "blob" && action !== "raw") return null;
	const ref = segments[marker + 2];
	if (!ref) return null;
	const path = pathFrom(segments.slice(marker + 3));
	if (path === null) return null;
	if (action === "tree" && !path) return makeTarget(url, host, "repo", owner, repo, ref);
	if (!path) return null;
	return makeTarget(url, host, action === "tree" ? "tree" : "blob", owner, repo, ref, path);
}

function parseBitbucket(url: URL, host: string, segments: string[]): RepoTarget | null {
	if (segments.length < 2) return null;
	const owner = segments[0]!;
	const repo = stripGit(segments[1]!);
	if (!validName(owner) || !validName(repo)) return null;
	if (segments.length === 2) return makeTarget(url, host, "repo", owner, repo);

	const action = segments[2];
	if (action !== "src" && action !== "raw") return null;
	const ref = segments[3];
	if (!ref) return null;
	const path = pathFrom(segments.slice(4));
	if (path === null) return null;
	if (action === "src" && !path) return makeTarget(url, host, "repo", owner, repo, ref);
	if (!path) return null;
	return makeTarget(url, host, action === "src" ? "tree" : "blob", owner, repo, ref, path);
}

function parseGitea(url: URL, host: string, segments: string[]): RepoTarget | null {
	if (segments.length < 2) return null;
	const owner = segments[0]!;
	const repo = stripGit(segments[1]!);
	if (!validName(owner) || !validName(repo)) return null;
	if (segments.length === 2) return makeTarget(url, host, "repo", owner, repo);

	const action = segments[2];
	if (action !== "src" && action !== "raw") return null;
	const refType = segments[3];
	if (refType !== "branch" && refType !== "tag" && refType !== "commit") return null;
	const ref = segments[4];
	if (!ref) return null;
	const path = pathFrom(segments.slice(5));
	if (path === null) return null;
	if (action === "src" && !path) return makeTarget(url, host, "repo", owner, repo, ref);
	if (!path) return null;
	return makeTarget(url, host, action === "src" ? "tree" : "blob", owner, repo, ref, path);
}

function parseExplicitGit(url: URL, host: string, segments: string[]): RepoTarget | null {
	if (segments.length < 2) return null;
	const last = segments.at(-1)!;
	if (!/\.git$/i.test(last)) return null;
	const repo = last.replace(/\.git$/i, "");
	const owner = segments.slice(0, -1).join("/");
	return makeTarget(url, host, "repo", owner, repo);
}

function makeTarget(
	url: URL,
	host: string,
	kind: RepoKind,
	owner: string,
	repo: string,
	ref?: string,
	path?: string,
): RepoTarget | null {
	if (!owner || !owner.split("/").every(validName) || !validName(repo)) return null;
	if (ref !== undefined && !validRef(ref)) return null;
	if (path !== undefined && !validPath(path)) return null;
	const base: RepoBase = {
		host,
		owner,
		repo,
		cloneUrl: `https://${host}/${owner}/${repo}.git`,
		url: url.href,
	};
	if (kind === "repo") return { ...base, kind, ...(ref !== undefined ? { ref } : {}) };
	if (!ref || !path) return null;
	return { ...base, kind, ref, path };
}

function canonicalHost(authority: string): string {
	return authority.toLowerCase().replace(/\.$/, "");
}

function pathSegments(url: URL): string[] {
	return url.pathname.split("/").filter(Boolean).map((part) => {
		try {
			return decodeURIComponent(part);
		} catch {
			return part;
		}
	});
}

function stripGit(value: string): string {
	return value.replace(/\.git$/i, "");
}

function validName(value: string): boolean {
	return NAME.test(value) && value !== "." && value !== "..";
}

function validRef(value: string): boolean {
	return value.length > 0 && value !== "." && value !== ".." && !/[\s\\/:]/.test(value);
}

function pathFrom(parts: string[]): string | null {
	if (parts.length === 0) return "";
	if (!parts.every((part) => part && part !== "." && part !== ".." && !/[\\/:]/.test(part))) return null;
	return parts.join("/");
}

function validPath(path: string): boolean {
	const parts = path.split("/");
	return parts.length > 0 && parts.every((part) => part && part !== "." && part !== ".." && !/[\\/:]/.test(part));
}
