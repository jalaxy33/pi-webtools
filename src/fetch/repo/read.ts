import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { FetchItem } from "../types.ts";
import { git } from "./git.ts";
import type { RepoTarget } from "./types.ts";

export async function readRepo(target: Extract<RepoTarget, { kind: "repo" }>, repoDir: string): Promise<FetchItem> {
	const branch = target.ref ?? (await git(["rev-parse", "--abbrev-ref", "HEAD"], repoDir)).trim();
	const entries = await listTree(repoDir, undefined);
	const readme = await readReadme(repoDir);
	const lines = [
		`Repository: ${target.host}/${target.owner}/${target.repo}`,
		`Local path: ${repoDir}`,
		`Branch: ${branch}`,
		"",
		"Entries:",
		...entries,
	];
	if (readme) lines.push("", `README: ${readme.name}`, "", readme.text);
	return {
		url: target.url,
		title: `${target.owner}/${target.repo}`,
		content: lines.join("\n"),
		error: null,
		cachePath: repoDir,
	};
}

export async function readTree(target: Extract<RepoTarget, { kind: "tree" }>, repoDir: string): Promise<FetchItem> {
	const localPath = join(repoDir, target.path);
	const info = await lstat(localPath).catch(() => null);
	if (info?.isFile()) return readFileAt(target.url, target.path, repoDir);
	if (info && !info.isDirectory()) throw new Error(`Repository path is not a directory: ${target.path}`);
	const entries = await listTree(repoDir, target.path);
	const title = `${target.owner}/${target.repo}/${target.path}`;
	return {
		url: target.url,
		title,
		content: [`Repository path: ${target.path}`, `Local path: ${localPath}`, "", "Entries:", ...entries].join("\n"),
		error: null,
		cachePath: localPath,
	};
}

export async function readBlob(target: Extract<RepoTarget, { kind: "blob" }>, repoDir: string): Promise<FetchItem> {
	return readFileAt(target.url, target.path, repoDir);
}

async function readFileAt(url: string, path: string, repoDir: string): Promise<FetchItem> {
	const localPath = join(repoDir, path);
	const info = await lstat(localPath).catch(() => null);
	if (!info?.isFile()) {
		if (info?.isSymbolicLink()) throw new Error(`Repository path is a symlink: ${path}`);
		throw new Error(`Repository path not found: ${path}`);
	}
	const data = await readFile(localPath);
	if (data.subarray(0, 8192).includes(0)) {
		throw new Error(`Repository file is binary: ${path}`);
	}
	const title = path.split("/").pop() ?? path;
	return {
		url,
		title,
		content: data.toString("utf8"),
		error: null,
		cachePath: localPath,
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
	if (entries.length === 0) throw new Error(`Repository path is empty or not found: ${path ?? "/"}`);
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
	const path = join(repoDir, candidate);
	const info = await lstat(path).catch(() => null);
	if (!info?.isFile()) return null;
	const text = await readFile(path, "utf8");
	const clipped = text.length > 8000 ? `${text.slice(0, 8000)}\n\n[README truncated at 8000 characters; read the local path for the rest.]` : text;
	return { name: candidate, text: clipped };
}

