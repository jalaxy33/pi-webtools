import { execFile } from "node:child_process";
import { readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../platform/config.ts";
import { cacheRoot, ensureDir, repoCachePath, touchPath } from "../platform/cache.ts";
import type { FetchItem } from "./types.ts";

export type GitHubTarget =
	| { kind: "repo"; owner: string; repo: string; ref?: string }
	| { kind: "tree"; owner: string; repo: string; ref: string; path: string }
	| { kind: "blob"; owner: string; repo: string; ref: string; path: string };

const NAME = /^[A-Za-z0-9._-]+$/;

export function parseGitHubUrl(raw: string): GitHubTarget | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	const host = url.hostname.toLowerCase();
	if (host !== "github.com" && host !== "www.github.com" && host !== "raw.githubusercontent.com") return null;
	const segments = url.pathname.split("/").filter(Boolean).map((part) => {
		try {
			return decodeURIComponent(part);
		} catch {
			return part;
		}
	});
	if (segments.length < 2) return null;
	const owner = segments[0]!;
	const repo = segments[1]!.replace(/\.git$/i, "");
	if (!NAME.test(owner) || !NAME.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") return null;

	if (host === "raw.githubusercontent.com") {
		if (segments.length < 4) return null;
		const ref = segments[2]!;
		const path = segments.slice(3).join("/");
		const safe = safePath(path);
		return safe ? { kind: "blob", owner, repo, ref, path: safe } : null;
	}

	if (segments.length === 2) return { kind: "repo", owner, repo };
	const action = segments[2];
	if (action !== "tree" && action !== "blob" && action !== "raw") return null;
	if (segments.length < 4) return null;
	const ref = segments[3]!;
	const path = segments.slice(4).join("/");
	if (!path && action === "tree") return { kind: "repo", owner, repo, ref };
	const safe = safePath(path);
	if (!safe) return null;
	if (action === "tree") return { kind: "tree", owner, repo, ref, path: safe };
	return { kind: "blob", owner, repo, ref, path: safe };
}

export async function fetchGitHub(target: GitHubTarget, config: Config, signal?: AbortSignal): Promise<FetchItem> {
	const ref = target.ref;
	const repoDir = repoCachePath(config, target.owner, target.repo, ref);
	const repoUrl = `https://github.com/${target.owner}/${target.repo}.git`;
	await ensureDir(join(cacheRoot(config), "repos", target.owner));
	await pruneRepo(repoDir, config);

	try {
		await ensureClone(repoDir, repoUrl, ref, config, signal);
		await touchPath(repoDir);
		if (target.kind === "repo") return await readRepo(target, repoDir);
		if (target.kind === "tree") return await readTree(target, repoDir);
		return await readBlob(target, repoDir);
	} catch (error) {
		return {
			url: targetUrl(target),
			title: "",
			content: "",
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function ensureClone(repoDir: string, repoUrl: string, ref: string | undefined, config: Config, signal?: AbortSignal): Promise<void> {
	if (await isRepoFresh(repoDir, config.github.refreshHours)) return;
	if (await exists(repoDir)) await rm(repoDir, { recursive: true, force: true });

	const parent = join(repoDir, "..");
	const temp = join(parent, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
	const args = ["clone", "--depth", "1", "--single-branch", "--no-tags"];
	if (ref) args.push("--branch", ref);
	args.push(repoUrl, temp);
	try {
		await git(args, parent, config, signal);
		try {
			await rename(temp, repoDir);
		} catch (error) {
			await rm(temp, { recursive: true, force: true }).catch(() => {});
			if (!(await isRepoFresh(repoDir, config.github.refreshHours))) throw error;
		}
	} catch (error) {
		await rm(temp, { recursive: true, force: true }).catch(() => {});
		const message = error instanceof Error ? error.message : String(error);
		if (ref && /not found|remote branch/i.test(message)) {
			throw new Error(`GitHub ref "${ref}" was not found in ${repoUrl}. Use a branch or tag name, or omit the ref.`);
		}
		throw new Error(`GitHub clone failed: ${message}`);
	}
}

async function readRepo(target: Extract<GitHubTarget, { kind: "repo" }>, repoDir: string): Promise<FetchItem> {
	const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], repoDir)).trim();
	const entries = await listTree(repoDir, undefined);
	const readme = await readReadme(repoDir);
	const lines = [
		`GitHub repository: ${target.owner}/${target.repo}`,
		`Local path: ${repoDir}`,
		`Branch: ${branch}`,
		"",
		"Entries:",
		...entries,
	];
	if (readme) lines.push("", `README: ${readme.name}`, "", readme.text);
	return {
		url: targetUrl(target),
		title: `${target.owner}/${target.repo}`,
		content: lines.join("\n"),
		error: null,
		cachePath: repoDir,
	};
}

async function readTree(target: Extract<GitHubTarget, { kind: "tree" }>, repoDir: string): Promise<FetchItem> {
	const entries = await listTree(repoDir, target.path);
	const title = `${target.owner}/${target.repo}/${target.path}`;
	return {
		url: targetUrl(target),
		title,
		content: [`GitHub path: ${target.path}`, `Local path: ${join(repoDir, target.path)}`, "", "Entries:", ...entries].join("\n"),
		error: null,
		cachePath: join(repoDir, target.path),
	};
}

async function readBlob(target: Extract<GitHubTarget, { kind: "blob" }>, repoDir: string): Promise<FetchItem> {
	const path = join(repoDir, target.path);
	let data: Buffer;
	try {
		data = await readFile(path);
	} catch {
		throw new Error(`GitHub path not found: ${target.path}`);
	}
	if (data.subarray(0, 8192).includes(0)) {
		throw new Error(`GitHub file is binary: ${target.path}`);
	}
	const title = target.path.split("/").pop() ?? target.path;
	return {
		url: targetUrl(target),
		title,
		content: data.toString("utf8"),
		error: null,
		cachePath: path,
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
	if (entries.length === 0) throw new Error(`GitHub path is empty or not found: ${path ?? "/"}`);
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
	const text = await readFile(join(repoDir, candidate), "utf8");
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
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			args,
			{
				cwd,
				encoding: "utf8",
				timeout: config ? config.github.timeoutSeconds * 1000 : 60_000,
				maxBuffer: 20 * 1024 * 1024,
				signal,
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
			},
			(error, stdout, stderr) => {
				if (error) {
					const message = (stderr || error.message).trim();
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						reject(new Error("git is required for GitHub repository fetches"));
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

function safePath(path: string): string | null {
	const parts = path.split("/").filter(Boolean);
	if (parts.length === 0) return null;
	if (parts.some((part) => part === "." || part === ".." || /[\\:]/.test(part))) return null;
	return parts.join("/");
}

function targetUrl(target: GitHubTarget): string {
	if (target.kind === "repo") {
		return target.ref
			? `https://github.com/${target.owner}/${target.repo}/tree/${target.ref}`
			: `https://github.com/${target.owner}/${target.repo}`;
	}
	return `https://github.com/${target.owner}/${target.repo}/${target.kind}/${target.ref}/${target.path}`;
}
