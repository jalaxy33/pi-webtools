import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import { assertAuthUrl, authHeaders, resolveAuthProfile } from "../src/platform/auth.ts";

const profile = {
	name: "work",
	hosts: ["docs.example.com"],
	headers: { Authorization: "Bearer token", Empty: "" },
	cache: "off" as const,
};

test("resolves auth profiles by name and true", () => {
	const config = defaults();
	config.fetch.auth.work = profile;
	expect(resolveAuthProfile("work", config)).toEqual(profile);
	expect(resolveAuthProfile(true, config)).toEqual(profile);
	expect(resolveAuthProfile(false, config)).toBeUndefined();
	expect(resolveAuthProfile(undefined, config)).toBeUndefined();
});

test("rejects an unknown profile", () => {
	const config = defaults();
	expect(() => resolveAuthProfile("missing", config)).toThrow(/Unknown auth profile/);
});

test("allows only HTTPS and configured hosts", () => {
	expect(() => assertAuthUrl(profile, "https://docs.example.com/page")).not.toThrow();
	expect(() => assertAuthUrl(profile, "https://sub.docs.example.com/page")).not.toThrow();
	expect(() => assertAuthUrl(profile, "http://docs.example.com/page")).toThrow(/HTTPS/);
	expect(() => assertAuthUrl(profile, "https://example.net/page")).toThrow(/not allowed/);
});

test("omits empty header values", () => {
	expect(authHeaders(profile)).toEqual({ Authorization: "Bearer token" });
});
