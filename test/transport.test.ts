import { test } from "node:test";
import { expect } from "./expect.ts";
import { defaults } from "../src/platform/config.ts";
import { resolveProxy, shouldUseCurl } from "../src/platform/proxy.ts";

test("uses the configured proxy and bypasses its noProxy list", () => {
	const config = defaults();
	config.network.proxy = "http://127.0.0.1:7890";
	expect(resolveProxy(new URL("https://example.com/"), config)).toEqual({ proxy: "http://127.0.0.1:7890/", source: "config" });
	config.network.noProxy = ["example.com"];
	expect(resolveProxy(new URL("https://docs.example.com/"), config).proxy).toBeNull();
});

test("NO_PROXY matches default and explicit ports", () => {
	const config = defaults();
	config.network.proxy = "http://127.0.0.1:7890";
	config.network.noProxy = ["example.com:443"];
	expect(resolveProxy(new URL("https://example.com/"), config).proxy).toBeNull();
	expect(resolveProxy(new URL("http://example.com/"), config).proxy).not.toBeNull();
	expect(resolveProxy(new URL("https://example.com:8443/"), config).proxy).not.toBeNull();
});

test("an empty proxy disables environment proxying", () => {
	const config = defaults();
	config.network.proxy = "";
	expect(resolveProxy(new URL("https://example.com/"), config).proxy).toBeNull();
});

test("loopback hosts never use a proxy", () => {
	const config = defaults();
	config.network.proxy = "http://127.0.0.1:7890";
	expect(resolveProxy(new URL("http://127.0.0.1:8080/"), config).proxy).toBeNull();
	expect(resolveProxy(new URL("http://localhost:8080/"), config).proxy).toBeNull();
});

test("SOCKS proxies use curl", () => {
	const config = defaults();
	config.network.proxy = "socks5://127.0.0.1:1080";
	expect(shouldUseCurl(resolveProxy(new URL("https://example.com/"), config).proxy, config)).toBe(true);
});

test("uses environment proxies and honors NO_PROXY", () => {
	const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY };
	process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
	process.env.NO_PROXY = "example.com";
	try {
		const config = defaults();
		delete config.network.proxy;
		expect(resolveProxy(new URL("https://other.com/"), config)).toEqual({ proxy: "http://127.0.0.1:7890/", source: "env" });
		expect(resolveProxy(new URL("https://example.com/"), config).proxy).toBeNull();
		expect(resolveProxy(new URL("https://docs.example.com/"), config).proxy).toBeNull();
	} finally {
		if (saved.HTTPS_PROXY === undefined) delete process.env.HTTPS_PROXY;
		else process.env.HTTPS_PROXY = saved.HTTPS_PROXY;
		if (saved.NO_PROXY === undefined) delete process.env.NO_PROXY;
		else process.env.NO_PROXY = saved.NO_PROXY;
	}
});
