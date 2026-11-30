import { rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config } from "../../platform/config.ts";
import { resolveProxy } from "../../platform/proxy.ts";
import { git } from "./git.ts";

export async function ensureClone(repoDir: string, repoUrl: string, ref: string | undefined, config: Config, signal?: AbortSignal): Promise<void> {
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


export async function pruneRepo(repoDir: string, config: Config): Promise<void> {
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

// The checkout root is touched on use so the cache TTL counts from last access.
// Reusing a clone is controlled separately by repos.refreshHours via .git/index.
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

