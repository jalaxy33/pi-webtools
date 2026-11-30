import type { FetchItem } from "./types.ts";

export function errorItem(url: string, error: string, status?: number): FetchItem {
	return { url, title: "", content: "", error, ...(status !== undefined ? { status } : {}) };
}

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
