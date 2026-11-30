import { execFile } from "node:child_process";
import { lstat, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config } from "../platform/config.ts";
import { cacheRoot, ensureDir, repoCachePath, touchPath } from "../platform/cache.ts";
import { assertUrlAllowed } from "../platform/net.ts";
import { resolveProxy } from "../platform/proxy.ts";
import type { FetchItem } from "./types.ts";

export type RepoKind = "repo" | "tree" | "blob";

type RepoBase = {
	host: string;
	owner: string;
	repo: string;
	cloneUrl: string;
	url: string;
};

export type RepoTarget =
	| (RepoBase & { kind: "repo"; ref?: string })
	| (RepoBase & { kind: "tree"; ref: string; path: string })
	| (RepoBase & { kind: "blob"; ref: string; path: string });

const NAME = /^[A-Za-z0-9._~+@-]+$/;
const GITEA_HOSTS = new Set(["codeberg.org", "gitea.com"]);

export function parseRepoUrl(raw: string): RepoTarget | null {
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

	if (known === "raw.githubusercontent.com") return parseGitHubRaw(url, segments);
	if (known === "github.com") return parseGitHub(url, cloneHost, segments);
	if (known === "gitlab.com") return parseGitLab(url, cloneHost, segments);
	if (known === "bitbucket.org") return parseBitbucket(url, cloneHost, segments);
	if (GITEA_HOSTS.has(known)) return parseGitea(url, cloneHost, segments);
	return parseExplicitGit(url, host, segments);
}

export async function fetchRepo(target: RepoTarget, config: Config, signal?: AbortSignal): Promise<FetchItem> {
	const repoDir = repoCachePath(config, target.host, target.owner, target.repo, target.ref);
	await ensureDir(dirname(repoDir));
	await pruneRepo(repoDir, config);

	try {
		await assertUrlAllowed(new URL(target.cloneUrl), config);
		await ensureClone(repoDir, target.cloneUrl, target.ref, config, signal);
		await touchPath(repoDir);
		if (target.kind === "repo") return await readRepo(target, repoDir);
		if (target.kind === "tree") return await readTree(target, repoDir);
		return await readBlob(target, repoDir);
	} catch (error) {
		return {
			url: target.url,
			title: "",
			content: "",
			error: error instanceof Error ? error.message : String(error),
		};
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

async function ensureClone(repoDir: string, repoUrl: string, ref: string | undefined, config: Config, signal?: AbortSignal): Promise<void> {
	if (await isRepoFresh(repoDir, config.repos.refreshHours)) return;
	if (await exists(repoDir)) await rm(repoDir, { recursive: true, force: true });

	const parent = dirname(repoDir);
	const temp = join(parent, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
	const proxy = resolveProxy(new URL(repoUrl), config).proxy ?? "";
	// Git follows redirects internally, which would bypass the URL check.
	const args = [
		"-c", `http.proxy=${proxy}`,
		"-c", "http.followRedirects=false",
		"clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags",
	];
	if (ref) args.push("--branch", ref);
	args.push(repoUrl, temp);
	try {
		await git(args, parent, config, signal);
		try {
			await rename(temp, repoDir);
		} catch (error) {
			await rm(temp, { recursive: true, force: true }).catch(() => {});
			if (!(await isRepoFresh(repoDir, config.repos.refreshHours))) throw error;
		}
	} catch (error) {
		await rm(temp, { recursive: true, force: true }).catch(() => {});
		const message = error instanceof Error ? error.message : String(error);
		if (ref && /not found|remote branch|couldn't find remote ref/i.test(message)) {
			throw new Error(`Repository ref "${ref}" was not found in ${repoUrl}. Use a branch or tag name, or omit the ref.`);
		}
		throw new Error(`Repository clone failed: ${message}`);
	}
}

async function readRepo(target: Extract<RepoTarget, { kind: "repo" }>, repoDir: string): Promise<FetchItem> {
	const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], repoDir)).trim();
	const entries = await listTree(repoDir, undefined);
	const readme = await readReadme(repoDir);
	const lines = [
		`Repository: ${target.host}/${target.owner}/${target.repo}`,
		`Local path: ${repoDir}`,
		`Branch: ${branch}`,
		"",
		"Entries:",
		...entries,
	];
	if (readme) lines.push("", `README: ${readme.name}`, "", readme.text);
	return {
		url: target.url,
		title: `${target.owner}/${target.repo}`,
		content: lines.join("\n"),
		error: null,
		cachePath: repoDir,
	};
}

async function readTree(target: Extract<RepoTarget, { kind: "tree" }>, repoDir: string): Promise<FetchItem> {
	const localPath = join(repoDir, target.path);
	const info = await lstat(localPath).catch(() => null);
	if (info?.isFile()) return readFileAt(target.url, target.path, repoDir);
	if (info && !info.isDirectory()) throw new Error(`Repository path is not a directory: ${target.path}`);
	const entries = await listTree(repoDir, target.path);
	const title = `${target.owner}/${target.repo}/${target.path}`;
	return {
		url: target.url,
		title,
		content: [`Repository path: ${target.path}`, `Local path: ${localPath}`, "", "Entries:", ...entries].join("\n"),
		error: null,
		cachePath: localPath,
	};
}

async function readBlob(target: Extract<RepoTarget, { kind: "blob" }>, repoDir: string): Promise<FetchItem> {
	return readFileAt(target.url, target.path, repoDir);
}

async function readFileAt(url: string, path: string, repoDir: string): Promise<FetchItem> {
	const localPath = join(repoDir, path);
	const info = await lstat(localPath).catch(() => null);
	if (!info?.isFile()) {
		if (info?.isSymbolicLink()) throw new Error(`Repository path is a symlink: ${path}`);
		throw new Error(`Repository path not found: ${path}`);
	}
	const data = await readFile(localPath);
	if (data.subarray(0, 8192).includes(0)) {
		throw new Error(`Repository file is binary: ${path}`);
	}
	const title = path.split("/").pop() ?? path;
	return {
		url,
		title,
		content: data.toString("utf8"),
		error: null,
		cachePath: localPath,
	};
}

async function listTree(repoDir: string, path: string | undefined): Promise<string[]> {
	const spec = path ? `HEAD:${path}` : "HEAD";
	const output = await git(["ls-tree", "-z", spec], repoDir);
	const entries: string[] = [];
	for (const record of output.split("\0")) {
		if (!record) continue;
		const tab = record.indexOf("\t");
		if (tab < 0) continue;
		const meta = record.slice(0, tab).split(" ");
		const name = record.slice(tab + 1);
		const type = meta[1];
		entries.push(type === "tree" ? `${name}/` : name);
		if (entries.length >= 400) {
			entries.push(`... (${Math.max(0, output.split("\0").length - 1 - entries.length)} more entries)`);
			break;
		}
	}
	if (entries.length === 0) throw new Error(`Repository path is empty or not found: ${path ?? "/"}`);
	return entries;
}

async function readReadme(repoDir: string): Promise<{ name: string; text: string } | null> {
	let names: string[];
	try {
		names = await readdir(repoDir);
	} catch {
		return null;
	}
	const lower = new Map(names.map((name) => [name.toLowerCase(), name]));
	const candidate = ["readme.md", "readme.markdown", "readme.rst", "readme.txt", "readme"]
		.map((name) => lower.get(name))
		.find((name): name is string => Boolean(name));
	if (!candidate) return null;
	const path = join(repoDir, candidate);
	const info = await lstat(path).catch(() => null);
	if (!info?.isFile()) return null;
	const text = await readFile(path, "utf8");
	const clipped = text.length > 8000 ? `${text.slice(0, 8000)}\n\n[README truncated at 8000 characters; read the local path for the rest.]` : text;
	return { name: candidate, text: clipped };
}

async function pruneRepo(repoDir: string, config: Config): Promise<void> {
	if (!(await exists(repoDir))) return;
	if (await isFresh(repoDir, config.cache.repoTtlDays * 24)) return;
	await rm(repoDir, { recursive: true, force: true }).catch(() => {});
}

async function isFresh(path: string, hours: number): Promise<boolean> {
	try {
		const info = await stat(path);
		return info.isDirectory() && Date.now() - info.mtimeMs < hours * 3_600_000;
	} catch {
		return false;
	}
}

// The repository root is touched on every use to keep the cache alive; the clone
// itself is refreshed based on FETCH_HEAD so a busy repository still updates.
async function isRepoFresh(path: string, hours: number): Promise<boolean> {
	try {
		const info = await stat(join(path, ".git", "index"));
		return Date.now() - info.mtimeMs < hours * 3_600_000;
	} catch {
		return false;
	}
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

function git(args: string[], cwd: string, config?: Config, signal?: AbortSignal): Promise<string> {
	const timeoutSeconds = config ? config.repos.timeoutSeconds : 60;
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			args,
			{
				cwd,
				encoding: "utf8",
				timeout: timeoutSeconds * 1000,
				maxBuffer: 20 * 1024 * 1024,
				signal,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANGUAGE: "C" },
			},
			(error, stdout, stderr) => {
				if (error) {
					const message = (stderr || error.message).trim();
					if (signal?.aborted) {
						reject(new Error("Aborted"));
						return;
					}
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						reject(new Error("git is required for repository fetches"));
						return;
					}
					if (error.killed) {
						reject(new Error(`git timed out after ${timeoutSeconds}s`));
						return;
					}
					reject(new Error(message || error.message));
					return;
				}
				resolve(stdout);
			},
		);
	});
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
