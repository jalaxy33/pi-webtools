import { dirname } from "node:path";
import type { Config } from "../../platform/config.ts";
import { ensureDir, repoCachePath, touchPath } from "../../platform/cache.ts";
import { assertUrlAllowed } from "../../platform/net.ts";
import type { FetchItem } from "../types.ts";
import { currentBranch, ensureBase, ensureWorktree } from "./clone.ts";
import { readBlob, readRepo, readTree } from "./read.ts";
import type { RepoTarget } from "./types.ts";

export { parseRepoUrl } from "./parse.ts";
export type { RepoKind, RepoTarget } from "./types.ts";

export async function fetchRepo(target: RepoTarget, config: Config, signal?: AbortSignal): Promise<FetchItem> {
	const baseDir = repoCachePath(config, target.host, target.owner, target.repo);
	await ensureDir(dirname(baseDir));

	try {
		await assertUrlAllowed(new URL(target.cloneUrl), config);
		await ensureBase(baseDir, target.cloneUrl, config, signal);
		const repoDir = target.ref && target.ref !== await currentBranch(baseDir)
			? repoCachePath(config, target.host, target.owner, target.repo, target.ref)
			: baseDir;
		if (repoDir !== baseDir) await ensureWorktree(baseDir, repoDir, target.cloneUrl, target.ref!, config, signal);
		await touchPath(repoDir);
		await touchPath(baseDir);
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
