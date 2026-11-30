import { messageOf } from "../shared/error.ts";
import type { FetchItem } from "./types.ts";

export { messageOf };

export function errorItem(url: string, error: string, status?: number): FetchItem {
	return { url, title: "", content: "", error, ...(status !== undefined ? { status } : {}) };
}
