export type FetchErrorCode =
	| "blocked"
	| "too-large"
	| "unsupported"
	| "credentials"
	| "invalid"
	| "timeout"
	| "redirect"
	| "http"
	| "network"
	| "extraction";

export class FetchError extends Error {
	readonly code: FetchErrorCode;
	readonly status?: number;

	constructor(code: FetchErrorCode, message: string, status?: number) {
		super(message);
		this.name = "FetchError";
		this.code = code;
		if (status !== undefined) this.status = status;
	}
}

export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isFallbackable(error: unknown): boolean {
	if (!(error instanceof FetchError)) return true;
	return error.code === "network" || error.code === "timeout" || error.code === "redirect" || error.code === "http" || error.code === "extraction";
}
