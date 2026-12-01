import type { Config } from "../platform/config.ts";
import type { ResolvedBackend } from "../platform/backends.ts";
import { runCommand } from "./command.ts";
import { runHttp } from "./http.ts";
import type { CallOptions } from "./protocol.ts";

export type RemoteFeature = "search" | "fetch" | "documents" | "repos";

export function isRemoteBackend(backend: ResolvedBackend): boolean {
	return backend.adapter === "command" || backend.adapter === "http";
}

export async function callRemote(
	backend: ResolvedBackend,
	feature: RemoteFeature,
	request: unknown,
	config: Config,
	options: CallOptions,
): Promise<unknown> {
	if (backend.adapter === "command") {
		return runCommand(backend, feature, request, config, options.timeoutSeconds, options.signal);
	}
	if (backend.adapter === "http") {
		return runHttp(backend, feature, request, config, options.timeoutSeconds, options.signal, options.file);
	}
	throw new Error(`Backend ${backend.name} is not a remote backend`);
}
