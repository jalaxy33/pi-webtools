import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";

let pruned = false;

export function cacheRoot(config: Config): string {
	return config.cache.dir;
}

export async function ensureDir(path: string): Promise<void> {
	await mkdir(path, { recursive: true, mode: 0o700 });
}

export function cacheKey(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function cacheFilePath(config: Config, kind: "pages" | "documents" | "images", key: string, extension: string): string {
	return join(cacheRoot(config), kind, `${cacheKey(key)}.${extension}`);
}

export async function writeCacheFile(config: Config, kind: "pages" | "documents" | "images", key: string, data: string | Uint8Array, extension: string): Promise<string> {
	const target = cacheFilePath(config, kind, key, extension);
	await ensureDir(dirname(target));
	const temp = join(dirname(target), `.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
	try {
		await writeFile(temp, data, { mode: 0o600 });
		await rename(temp, target);
	} catch (error) {
		await unlink(temp).catch(() => {});
		throw error;
	}
	return target;
}

export async function saveText(config: Config, kind: "pages" | "documents", key: string, text: string, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, text, extension);
	} catch {
		return undefined;
	}
}

export async function saveBytes(config: Config, kind: "documents" | "images", key: string, bytes: Uint8Array, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, bytes, extension);
	} catch {
		return undefined;
	}
}

export function repoCachePath(config: Config, host: string, owner: string, repo: string, ref?: string): string {
	const namespace = owner.split("/").filter(Boolean).map(sanitize);
	const base = join(cacheRoot(config), "repos", sanitize(host), ...namespace, sanitize(repo));
	return ref ? join(base, ".worktrees", sanitize(ref)) : base;
}

export async function touchPath(path: string): Promise<void> {
	const now = new Date();
	await utimes(path, now, now).catch(() => {});
}

export async function pruneCache(config: Config): Promise<void> {
	if (pruned) return;
	pruned = true;
	const root = cacheRoot(config);
	const fileCutoff = Date.now() - config.cache.ttlHours * 3_600_000;
	const repoCutoff = Date.now() - config.cache.repoTtlDays * 86_400_000;

	for (const kind of ["pages", "documents", "images"] as const) {
		const dir = join(root, kind);
		let names: string[];
		try {
			names = await readdir(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			const path = join(dir, name);
			try {
				const info = await stat(path);
				if (info.isFile() && info.mtimeMs < fileCutoff) await unlink(path);
				else if (info.isDirectory() && kind === "documents" && name.startsWith(".cmd-") && info.mtimeMs < fileCutoff) {
					await rm(path, { recursive: true, force: true });
				}
			} catch {
				// Another process may have removed it first.
			}
		}
	}

	const curl = join(root, "curl");
	try {
		for (const name of await readdir(curl)) {
			const path = join(curl, name);
			try {
				const info = await stat(path);
				if (info.isDirectory() && info.mtimeMs < fileCutoff) await rm(path, { recursive: true, force: true });
			} catch {
				// Another process may have removed it first.
			}
		}
	} catch {
		// No curl temp directory yet.
	}

	const repos = join(root, "repos");
	await pruneRepoDirectories(repos, repoCutoff, true).catch(() => {});
}

async function pruneRepoDirectories(dir: string, cutoff: number, root = false): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const path = join(dir, entry.name);
		if (await isRepository(path)) {
			try {
				const info = await stat(path);
				if (info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
			} catch {
				// Ignore races with another Pi process.
			}
			continue;
		}
		await pruneRepoDirectories(path, cutoff);
	}
	if (root) return;
	try {
		if ((await readdir(dir)).length === 0) await rm(dir, { recursive: true, force: true });
	} catch {
		// Ignore races.
	}
}

async function isRepository(path: string): Promise<boolean> {
	try {
		return (await stat(join(path, ".git"))).isDirectory();
	} catch {
		return false;
	}
}

function sanitize(value: string): string {
	const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	if (cleaned === "." || cleaned === "..") return "ref";
	return cleaned.slice(0, 80) || "ref";
}
