import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaults } from "../src/platform/config.ts";
import { pruneCache, repoCachePath } from "../src/platform/cache.ts";

async function makeRepo(root: string, path: string, ageDays: number): Promise<string> {
	const repo = join(root, "repos", path);
	await mkdir(join(repo, ".git"), { recursive: true });
	await writeFile(join(repo, ".git", "index"), "x");
	const when = new Date(Date.now() - ageDays * 86_400_000);
	await utimes(repo, when, when);
	return repo;
}

test("keeps ref worktrees inside the base repository cache", () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-webtools-cache";
	expect(repoCachePath(config, "github.com", "owner", "repo")).toBe("/tmp/pi-webtools-cache/repos/github.com/owner/repo");
	expect(repoCachePath(config, "github.com", "owner", "repo", "main")).toBe("/tmp/pi-webtools-cache/repos/github.com/owner/repo/.worktrees/main");
});

test("prunes nested repository caches by repository mtime", async () => {
	const dir = await mkdtemp("/tmp/pi-webtools-cache-");
	try {
		const oldRepo = await makeRepo(dir, "gitlab.com/group/subgroup/old", 10);
		const freshRepo = await makeRepo(dir, "codeberg.org/owner/fresh", 0);
		const config = defaults();
		config.cache.dir = dir;
		config.cache.repoTtlDays = 1;
		await pruneCache(config);
		await expect(stat(oldRepo)).rejects.toThrow();
		expect((await stat(freshRepo)).isDirectory()).toBe(true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
