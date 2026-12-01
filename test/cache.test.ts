import { test } from "node:test";
import { expect } from "./expect.ts";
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

test("keeps ref worktrees inside the backend repository cache", () => {
	const config = defaults();
	config.cache.dir = "/tmp/pi-web-tools-cache";
	const base = repoCachePath(config, "git", "github.com", "owner", "repo", "clone-key");
	expect(base).toBe("/tmp/pi-web-tools-cache/repos/git/github.com/owner/repo/clone-key");
	expect(repoCachePath(config, "git", "github.com", "owner", "repo", "clone-key", "main")).toBe(`${base}/.worktrees/main`);
});

test("prunes nested repository caches by repository mtime", async () => {
	const dir = await mkdtemp("/tmp/pi-web-tools-cache-");
	try {
		const oldRepo = await makeRepo(dir, "git/gitlab.com/group/subgroup/old/key", 10);
		const freshRepo = await makeRepo(dir, "git/codeberg.org/owner/fresh/key", 0);
		const config = defaults();
		config.cache.dir = dir;
		config.cache.repoRetainDays = 1;
		await pruneCache(config);
		await expect(stat(oldRepo)).rejects.toThrow();
		expect((await stat(freshRepo)).isDirectory()).toBe(true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("enforces the total cache size limit", async () => {
	const dir = await mkdtemp("/tmp/pi-web-tools-cache-");
	try {
		const old = join(dir, "pages", "old.md");
		const fresh = join(dir, "records", "fresh.json");
		await mkdir(join(dir, "pages"), { recursive: true });
		await mkdir(join(dir, "records"), { recursive: true });
		await writeFile(old, "x".repeat(700 * 1024));
		await writeFile(fresh, "y".repeat(700 * 1024));
		const when = new Date(Date.now() - 3_600_000);
		await utimes(old, when, when);
		const config = defaults();
		config.cache.dir = dir;
		config.cache.maxMB = 1;
		await pruneCache(config);
		await expect(stat(old)).rejects.toThrow();
		expect((await stat(fresh)).isFile()).toBe(true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("prunes files by retention hours", async () => {
	const dir = await mkdtemp("/tmp/pi-web-tools-cache-");
	try {
		const old = join(dir, "pages", "old.md");
		const fresh = join(dir, "pages", "fresh.md");
		await mkdir(join(dir, "pages"), { recursive: true });
		await writeFile(old, "old");
		await writeFile(fresh, "fresh");
		const when = new Date(Date.now() - 2 * 3_600_000);
		await utimes(old, when, when);
		const config = defaults();
		config.cache.dir = dir;
		config.cache.retainHours = 1;
		await pruneCache(config);
		await expect(stat(old)).rejects.toThrow();
		expect((await stat(fresh)).isFile()).toBe(true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
