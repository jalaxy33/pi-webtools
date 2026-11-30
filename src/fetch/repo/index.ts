import { dirname } from "node:path";
import type { Config } from "../../platform/config.ts";
import { ensureDir, repoCachePath, touchPath } from "../../platform/cache.ts";
import { assertUrlAllowed } from "../../platform/net.ts";
import type { FetchItem } from "../types.ts";
import { ensureClone, pruneRepo } from "./clone.ts";
import { readBlob, readRepo, readTree } from "./read.ts";
import type { RepoTarget } from "./types.ts";

export { parseRepoUrl } from "./parse.ts";
export type { RepoKind, RepoTarget } from "./types.ts";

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
