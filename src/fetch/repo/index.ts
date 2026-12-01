import { dirname } from "node:path";
import type { Config } from "../../platform/config.ts";
import type { ResolvedBackend } from "../../platform/backends.ts";
import { cacheKey, ensureDir, repoCachePath, saveText, touchPath } from "../../platform/cache.ts";
import { callRemote, isRemoteBackend } from "../../backends/index.ts";
import { reposItem } from "../../backends/protocol.ts";
import { messageOf } from "../../shared/error.ts";
import type { FetchItem } from "../types.ts";
import { currentBranch, ensureBase, ensureWorktree, mirrorCandidates } from "./clone.ts";
import { readBlob, readRepo, readTree } from "./read.ts";
import { parseRepoUrl } from "./parse.ts";
import type { RepoTarget } from "./types.ts";

export { parseRepoUrl } from "./parse.ts";
export type { RepoKind, RepoTarget } from "./types.ts";

export async function fetchRepo(url: string, config: Config, signal?: AbortSignal): Promise<FetchItem | null> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
	const backends: ResolvedBackend[] = [];
	const explicitGit = parsed.pathname.endsWith(".git");
	for (const name of config.repos.backends) {
		const backend = config.backends[name];
		if (!backend?.repos) continue;
		const matchesHost = hostMatchesAny(host, backend.repos.hosts);
		const matchesGitSuffix = explicitGit && backend.adapter === "git" && (backend.repos.layout === "auto" || backend.repos.layout === "generic");
		if (matchesHost || matchesGitSuffix) backends.push(backend);
	}
	if (backends.length === 0) return null;

	const errors: string[] = [];
	let recognized = false;
	for (const backend of backends) {
		if (signal?.aborted) return errorItem(url, "Aborted");
		if (isRemoteBackend(backend)) {
			recognized = true;
			try {
				const data = await callRemote(backend, "repos", { url }, config, { timeoutSeconds: config.repos.timeoutSeconds, signal });
				const item = reposItem(data, `Backend ${backend.name}`, url);
				const capped = capContent(item, config.maxContentChars);
				if (!capped.sourcePath) {
					const cachePath = await saveText(config, "pages", url, capped.content, "md");
					if (cachePath) capped.cachePath = cachePath;
				}
				return capped;
			} catch (error) {
				errors.push(`${backend.name}: ${messageOf(error)}`);
				continue;
			}
		}
		if (backend.adapter !== "git") {
			errors.push(`${backend.name}: unsupported repos adapter`);
			continue;
		}
		const target = parseRepoUrl(url, backend.repos!.layout);
		if (!target) continue;
		recognized = true;
		try {
			return await fetchGit(target, backend, config, signal);
		} catch (error) {
			errors.push(`${backend.name}: ${messageOf(error)}`);
		}
	}
	if (!recognized) return null;
	return errorItem(url, errors.join("; ") || "Repository fetch failed");
}

async function fetchGit(target: RepoTarget, backend: ResolvedBackend, config: Config, signal?: AbortSignal): Promise<FetchItem> {
	const candidates = mirrorCandidates(target, config.repos.mirrors);
	const cloneKey = cacheKey(candidates.join("\n"));
	const baseDir = repoCachePath(config, backend.name, target.host, target.owner, target.repo, cloneKey);
	await ensureDir(dirname(baseDir));
	const cloneUrl = await ensureBase(baseDir, candidates, config, signal);
	const repoDir = target.ref && target.ref !== await currentBranch(baseDir)
		? repoCachePath(config, backend.name, target.host, target.owner, target.repo, cloneKey, target.ref)
		: baseDir;
	if (repoDir !== baseDir) await ensureWorktree(baseDir, repoDir, cloneUrl, target.ref!, config, signal);
	await touchPath(repoDir);
	await touchPath(baseDir);
	if (target.kind === "repo") return capContent(await readRepo(target, repoDir), config.maxContentChars);
	if (target.kind === "tree") return capContent(await readTree(target, repoDir), config.maxContentChars);
	return capContent(await readBlob(target, repoDir), config.maxContentChars);
}

function capContent(item: FetchItem, limit: number): FetchItem {
	if (item.content.length <= limit) return item;
	return {
		...item,
		content: `${item.content.slice(0, limit).trimEnd()}\n\n[Content truncated at ${limit} characters.]`,
	};
}

function hostMatchesAny(host: string, patterns: string[]): boolean {
	return patterns.some((pattern) => hostMatches(host, pattern.trim().toLowerCase()));
}

function hostMatches(host: string, pattern: string): boolean {
	if (pattern === host) return true;
	if (pattern.startsWith("*.")) {
		const suffix = pattern.slice(2);
		return host.endsWith(`.${suffix}`);
	}
	return host.endsWith(`.${pattern}`);
}

function errorItem(url: string, error: string): FetchItem {
	return { url, title: "", content: "", error };
}
