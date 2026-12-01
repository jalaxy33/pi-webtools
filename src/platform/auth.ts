import type { AuthProfile, Config } from "./config.ts";

export function resolveAuthProfile(request: string | boolean | undefined, config: Config): AuthProfile | undefined {
	if (request === undefined || request === false) return undefined;
	const profiles = Object.values(config.fetch.auth);
	if (request === true) {
		if (profiles.length !== 1) {
			throw new Error(profiles.length === 0
				? "auth: true needs an auth profile in webtools.json"
				: "auth: true needs exactly one auth profile; pass its name instead");
		}
		return profiles[0];
	}
	const name = request.trim();
	const profile = config.fetch.auth[name];
	if (!profile) {
		throw new Error(`Unknown auth profile ${JSON.stringify(name)}. Available: ${profiles.map((entry) => entry.name).join(", ") || "none"}`);
	}
	return profile;
}

export function assertAuthUrl(profile: AuthProfile, rawUrl: string): void {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error(`Authenticated fetch requires an HTTPS URL: ${rawUrl}`);
	}
	if (url.protocol !== "https:") throw new Error("Authenticated fetch requires an HTTPS URL");
	const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!profile.hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))) {
		throw new Error(`URL host ${hostname} is not allowed by auth profile ${profile.name}`);
	}
}

export function authHeaders(profile: AuthProfile | undefined): Record<string, string> {
	if (!profile) return {};
	return Object.fromEntries(Object.entries(profile.headers).filter(([, value]) => value !== ""));
}
