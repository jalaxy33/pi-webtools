import { expect, test } from "bun:test";
import { defaults } from "../src/platform/config.ts";
import { fetchOne } from "../src/fetch/index.ts";

function config() {
	const value = defaults();
	value.cache.dir = "/tmp/pi-webtools-test-cache";
	value.network.proxy = "";
	value.fetch.providers = ["http", "jina", "firecrawl"];
	return value;
}

test("rejects unsupported schemes before trying hosted fallbacks", async () => {
	const ftp = await fetchOne("ftp://example.com/file.txt", "readable", config());
	expect(ftp.error).toContain("Unsupported URL scheme");
	const file = await fetchOne("file:///etc/passwd", "readable", config());
	expect(file.error).toContain("Unsupported URL scheme");
});

test("rejects URL credentials before trying hosted fallbacks", async () => {
	const result = await fetchOne("https://user:pass@example.com/", "readable", config());
	expect(result.error).toContain("credentials are not supported");
});

test("rejects malformed URLs", async () => {
	const result = await fetchOne("http://", "readable", config());
	expect(result.error).toBe("Invalid URL");
});
