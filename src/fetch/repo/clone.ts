import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config } from "../../platform/config.ts";
import { assertUrlAllowed } from "../../platform/net.ts";
import { resolveProxy } from "../../platform/proxy.ts";
import { git } from "./git.ts";
import type { RepoTarget } from "./types.ts";

export async function ensureBase(baseDir: string, candidates: string[], config: Config, signal?: AbortSignal): Promise<string> {
	if (await isRepoFresh(baseDir, config.repos.refreshHours)) return candidates[0]!;
	const parent = dirname(baseDir);
	await mkdir(parent, { recursive: true, mode: 0o700 });
	const errors: string[] = [];

	for (const repoUrl of candidates) {
		if (signal?.aborted) throw new Error("Aborted");
		try {
			await assertUrlAllowed(new URL(repoUrl), config);
		} catch (error) {
			errors.push(`${repoUrl}: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		const temp = join(parent, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
		const args = ["clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags", repoUrl, temp];
		try {
			await gitWithProxy(args, parent, repoUrl, config, signal);
			await rm(baseDir, { recursive: true, force: true }).catch(() => {});
			try {
				await rename(temp, baseDir);
			} catch (error) {
				await rm(temp, { recursive: true, force: true }).catch(() => {});
				if (!(await isRepoFresh(baseDir, config.repos.refreshHours))) throw error;
			}
			return repoUrl;
		} catch (error) {
			await rm(temp, { recursive: true, force: true }).catch(() => {});
			errors.push(`${repoUrl}: ${errorMessage(error)}`);
		}
	}
	throw new Error(`Repository clone failed: ${errors.join("; ")}`);
}

export async function ensureWorktree(baseDir: string, worktreeDir: string, repoUrl: string, ref: string, config: Config, signal?: AbortSignal): Promise<void> {
	if (await isWorktreeFresh(worktreeDir, config.repos.refreshHours)) return;
	if (await exists(worktreeDir)) {
		await git(["worktree", "remove", "--force", worktreeDir], baseDir).catch(() => {});
		await rm(worktreeDir, { recursive: true, force: true }).catch(() => {});
	}
	await mkdir(dirname(worktreeDir), { recursive: true, mode: 0o700 });
	try {
		const known = await git(["rev-parse", "--verify", `${ref}^{commit}`], baseDir).then(() => true).catch(() => false);
		let target = ref;
		if (!known) {
			await gitWithProxy(["fetch", "--quiet", "--depth", "1", "origin", ref], baseDir, repoUrl, config, signal);
			target = "FETCH_HEAD";
		}
		await git(["worktree", "add", "--force", "--detach", worktreeDir, target], baseDir, config, signal);
	} catch (error) {
		const message = errorMessage(error);
		if (/not found|remote branch|couldn't find remote ref/i.test(message)) {
			throw new Error(`Repository ref "${ref}" was not found in ${repoUrl}. Use a branch or tag name, or omit the ref.`);
		}
		throw new Error(`Repository worktree failed: ${message}`);
	}
}

export function mirrorCandidates(target: RepoTarget, mirrors: Record<string, string[]>): string[] {
	const templates = mirrors[target.host] ?? [];
	const urls = templates.map((template) => renderMirror(template, target));
	urls.push(target.cloneUrl);
	return urls.filter((url, index) => urls.indexOf(url) === index);
}

function renderMirror(template: string, target: RepoTarget): string {
	const values: Record<string, string> = {
		host: target.host,
		namespace: target.owner,
		repo: target.repo,
		ref: target.kind === "repo" ? target.ref ?? "" : target.ref,
		path: target.kind === "repo" ? "" : target.path,
		url: target.cloneUrl,
	};
	if (!template.includes("{{")) {
		return `${template.replace(/\/+$/, "")}/${target.owner}/${target.repo}.git`;
	}
	return template.replace(/\{\{([^}]*)\}\}/g, (_match, name: string) => values[name] ?? "");
}

export async function currentBranch(baseDir: string): Promise<string> {
	return (await git(["rev-parse", "--abbrev-ref", "HEAD"], baseDir)).trim();
}

async function gitWithProxy(args: string[], cwd: string, repoUrl: string, config: Config, signal?: AbortSignal): Promise<string> {
	const proxy = resolveProxy(new URL(repoUrl), config).proxy ?? "";
	return git([
		"-c", `http.proxy=${proxy}`,
		"-c", "http.followRedirects=false",
		...args,
	], cwd, config, signal);
}

async function isFresh(path: string, hours: number): Promise<boolean> {
	try {
		const info = await stat(path);
		return info.isDirectory() && Date.now() - info.mtimeMs < hours * 3_600_000;
	} catch {
		return false;
	}
}

async function isRepoFresh(path: string, hours: number): Promise<boolean> {
	try {
		const info = await stat(join(path, ".git", "index"));
		return Date.now() - info.mtimeMs < hours * 3_600_000;
	} catch {
		return false;
	}
}

async function isWorktreeFresh(path: string, hours: number): Promise<boolean> {
	try {
		const info = await stat(join(path, ".git"));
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

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
