import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";

export type CacheKind = "records" | "pages" | "documents" | "images" | "downloads";

const pruned = new Map<string, number>();
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

export function cacheRoot(config: Config): string {
	return config.cache.dir;
}

export async function ensureDir(path: string): Promise<void> {
	await mkdir(path, { recursive: true, mode: 0o700 });
}

export async function ensureCacheRoot(config: Config): Promise<string> {
	const root = cacheRoot(config);
	const info = await lstat(root).catch(() => null);
	if (info?.isSymbolicLink()) throw new Error(`Cache directory must not be a symbolic link: ${root}`);
	if (info && !info.isDirectory()) throw new Error(`Cache path is not a directory: ${root}`);
	await ensureDir(root);
	return root;
}

export function cacheKey(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function cacheFilePath(config: Config, kind: CacheKind, key: string, extension: string): string {
	return join(cacheRoot(config), kind, `${cacheKey(key)}.${extension}`);
}

export async function writeCacheFile(config: Config, kind: CacheKind, key: string, data: string | Uint8Array, extension: string): Promise<string> {
	await ensureCacheRoot(config);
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

export async function saveText(config: Config, kind: "pages" | "documents" | "records", key: string, text: string, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, text, extension);
	} catch {
		return undefined;
	}
}

export async function saveBytes(config: Config, kind: "documents" | "images" | "downloads", key: string, bytes: Uint8Array, extension: string): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, kind, key, bytes, extension);
	} catch {
		return undefined;
	}
}

export async function saveRecord(config: Config, kind: "search" | "fetch", key: string, value: unknown): Promise<string | undefined> {
	try {
		return await writeCacheFile(config, "records", `${kind}:${key}`, JSON.stringify(value, null, 2), "json");
	} catch {
		return undefined;
	}
}

export function repoCachePath(
	config: Config,
	backend: string,
	host: string,
	owner: string,
	repo: string,
	cloneKey: string,
	ref?: string,
): string {
	const namespace = owner.split("/").filter(Boolean).map(sanitize);
	const base = join(cacheRoot(config), "repos", sanitize(backend), sanitize(host), ...namespace, sanitize(repo), sanitize(cloneKey).slice(0, 32));
	return ref ? join(base, ".worktrees", sanitize(ref)) : base;
}

export async function touchPath(path: string): Promise<void> {
	const now = new Date();
	await utimes(path, now, now).catch(() => {});
}

export async function pruneCache(config: Config): Promise<void> {
	const root = cacheRoot(config);
	const last = pruned.get(root);
	if (last !== undefined && Date.now() - last < PRUNE_INTERVAL_MS) return;
	pruned.set(root, Date.now());
	await ensureCacheRoot(config).catch(() => {});
	const fileCutoff = Date.now() - config.cache.retainHours * 3_600_000;
	const repoCutoff = Date.now() - config.cache.repoRetainDays * 86_400_000;

	for (const kind of ["records", "pages", "documents", "images", "downloads"] as const) {
		await pruneFiles(join(root, kind), fileCutoff);
	}
	await pruneDirectories(join(root, "commands"), fileCutoff);
	await pruneDirectories(join(root, "curl"), fileCutoff);
	await pruneRepoDirectories(join(root, "repos"), repoCutoff, true).catch(() => {});

	if (config.cache.maxMB > 0) await enforceSizeLimit(root, config.cache.maxMB * 1024 * 1024);
}

async function pruneFiles(dir: string, cutoff: number): Promise<void> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(dir, name);
		try {
			const info = await lstat(path);
			if (info.isFile() && info.mtimeMs < cutoff) await unlink(path);
		} catch {
			// Another process may have removed it first.
		}
	}
}

async function pruneDirectories(dir: string, cutoff: number): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const path = join(dir, entry.name);
		try {
			const info = await lstat(path);
			if (info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
		} catch {
			// Ignore races with another Pi process.
		}
	}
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
				const info = await lstat(path);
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

type DeletionItem = {
	path: string;
	size: number;
	mtimeMs: number;
	priority: number;
};

const PRIORITY: Record<string, number> = {
	curl: 0,
	commands: 1,
	downloads: 2,
	pages: 3,
	images: 3,
	documents: 4,
	records: 5,
	repos: 6,
};

async function enforceSizeLimit(root: string, limit: number): Promise<void> {
	const items = await collectDeletionItems(root);
	let total = items.reduce((sum, item) => sum + item.size, 0);
	if (total <= limit) return;
	items.sort((a, b) => a.priority - b.priority || a.mtimeMs - b.mtimeMs);
	for (const item of items) {
		if (total <= limit) break;
		try {
			await rm(item.path, { recursive: true, force: true });
			total -= item.size;
		} catch {
			// Ignore races and permission errors; the next prune will retry.
		}
	}
}

async function collectDeletionItems(root: string): Promise<DeletionItem[]> {
	const items: DeletionItem[] = [];
	let names: string[];
	try {
		names = await readdir(root, { withFileTypes: true }).then((entries) => entries.map((entry) => entry.name));
	} catch {
		return items;
	}
	for (const name of names) {
		const path = join(root, name);
		const priority = PRIORITY[name] ?? 7;
		if (name === "repos") {
			await collectRepoDirs(path, priority, items);
			continue;
		}
		if (name === "commands" || name === "curl") {
			await collectTopDirs(path, priority, items);
			continue;
		}
		if (name === "records" || name === "pages" || name === "documents" || name === "images" || name === "downloads") {
			await collectFiles(path, priority, items);
		}
	}
	return items;
}

async function collectFiles(dir: string, priority: number, items: DeletionItem[]): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			await collectFiles(path, priority, items);
			continue;
		}
		if (!entry.isFile()) continue;
		try {
			const info = await lstat(path);
			items.push({ path, size: info.size, mtimeMs: info.mtimeMs, priority });
		} catch {
			// Ignore files removed during the scan.
		}
	}
}

async function collectTopDirs(dir: string, priority: number, items: DeletionItem[]): Promise<void> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const path = join(dir, entry.name);
		const size = await directorySize(path);
		const info = await lstat(path).catch(() => null);
		if (info) items.push({ path, size, mtimeMs: info.mtimeMs, priority });
	}
}

async function collectRepoDirs(dir: string, priority: number, items: DeletionItem[]): Promise<void> {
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
			const size = await directorySize(path);
			const info = await lstat(path).catch(() => null);
			if (info) items.push({ path, size, mtimeMs: info.mtimeMs, priority });
			continue;
		}
		await collectRepoDirs(path, priority, items);
	}
}

async function directorySize(dir: string): Promise<number> {
	let total = 0;
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return 0;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) total += await directorySize(path);
		else if (entry.isFile()) total += (await lstat(path).catch(() => null))?.size ?? 0;
	}
	return total;
}

function sanitize(value: string): string {
	const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	if (cleaned === "." || cleaned === "..") return "ref";
	return cleaned.slice(0, 80) || "ref";
}
