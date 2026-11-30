import type { Config } from "../../platform/config.ts";
import { fetchWithTransport } from "../../platform/transport.ts";

export function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function text(value: unknown): string {
	return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function firstText(...values: unknown[]): string {
	for (const value of values) {
		const result = text(value);
		if (result) return result;
	}
	return "";
}

export function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function withTimeout(seconds: number, signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(seconds * 1000);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function requestJson(
	url: string,
	init: RequestInit,
	timeoutSeconds: number,
	signal: AbortSignal | undefined,
	label: string,
	config: Config,
): Promise<unknown> {
	let response: Response;
	try {
		response = await fetchWithTransport(url, { ...init, signal: withTimeout(timeoutSeconds, signal) }, config);
	} catch (error) {
		if (signal?.aborted) throw new Error("Aborted");
		throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		const secret = secretFromHeaders(init.headers);
		throw new Error(`${label} error ${response.status}: ${redact(body, secret).slice(0, 300)}`);
	}
	try {
		return await response.json();
	} catch (error) {
		throw new Error(`${label} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
}

export function queryWithDomains(query: string, domains: { include: string[]; exclude: string[] }): string {
	const parts = [query.trim()];
	if (domains.include.length > 0) parts.push(`(${domains.include.map((domain) => `site:${domain}`).join(" OR ")})`);
	for (const domain of domains.exclude) parts.push(`-site:${domain}`);
	return parts.join(" ");
}

function secretFromHeaders(headers: RequestInit["headers"]): string | undefined {
	if (!headers) return undefined;
	let value: string | null | undefined;
	if (headers instanceof Headers) {
		value = headers.get("authorization") ?? headers.get("x-subscription-token") ?? headers.get("x-api-key");
	} else if (Array.isArray(headers)) {
		value = headers.find(([name]) => ["authorization", "x-subscription-token", "x-api-key"].includes((name ?? "").toLowerCase()))?.[1] as string | undefined;
	} else {
		const entries = Object.entries(headers);
		value = entries.find(([name]) => ["authorization", "x-subscription-token", "x-api-key"].includes((name ?? "").toLowerCase()))?.[1] as string | undefined;
	}
	return value?.replace(/^Bearer\s+/i, "");
}

function redact(text: string, secret: string | undefined): string {
	return secret ? text.split(secret).join("[redacted]") : text;
}
