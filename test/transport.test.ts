import { expect, test } from "bun:test";
import { defaults } from "../src/config.ts";
import { resolveProxy, shouldUseCurl } from "../src/transport.ts";

test("uses the configured proxy and bypasses its noProxy list", () => {
	const config = defaults();
	config.network.proxy = "http://127.0.0.1:7890";
	expect(resolveProxy(new URL("https://example.com/"), config)).toEqual({ proxy: "http://127.0.0.1:7890/", source: "config" });
	config.network.noProxy = ["example.com"];
	expect(resolveProxy(new URL("https://docs.example.com/"), config).proxy).toBeNull();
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
